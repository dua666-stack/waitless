window.__ModuleLoader__.load({
  id: 'waitless',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const API = '/waitless/api'
    const TITLE_PREFIX = 'DSH Waitless '
    const PANEL_ID = 'waitless'
    const HEADERS = {
      'content-type': 'application/json',
      'x-waitless': '1',
    }

    function makeId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
      } catch {}
      const bytes = new Uint8Array(16)
      if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes)
      else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20)
    }

    function withTimeout(promise, ms) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const error = new Error('请求超时，等待舱仍在启动时可以再点一次。')
          error.code = 'TIMEOUT'
          reject(error)
        }, ms)
        promise.then((value) => { clearTimeout(timer); resolve(value) }, (error) => { clearTimeout(timer); reject(error) })
      })
    }

    async function callPanel(action, id, bounds) {
      const payload = bounds === undefined ? { action, id } : { action, id, bounds }
      const response = await fetch(API + '/panel', {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify(payload),
        cache: 'no-store',
      })
      let data = null
      try { data = await response.json() } catch {}
      if (!response.ok || !data || !data.ok) {
        const error = new Error((data && data.error && data.error.message) || ('HTTP ' + response.status))
        error.code = (data && data.error && data.error.code) || ('HTTP_' + response.status)
        throw error
      }
      return data
    }

    function closeHelper(id, keepalive) {
      if (!id) return Promise.resolve()
      return fetch(API + '/panel', {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify({ action: 'close', id }),
        cache: 'no-store',
        keepalive: Boolean(keepalive),
      }).catch(() => {})
    }

    function trace(step) {
      try {
        void fetch(API + '/trace', {
          method: 'POST',
          headers: HEADERS,
          body: JSON.stringify({ step: String(step).slice(0, 160) }),
          cache: 'no-store',
          keepalive: true,
        }).catch(() => {})
      } catch {}
    }

    /**
     * Pushes an aggregate of per-Session status to the Host so the native HUD
     * does not need to know any DSH internals or session ids. The bridge is
     * active only while the waitless page is mounted.
     */
    function installRadarBridge(ctx, shared) {
      const status = ctx.uiSession && ctx.uiSession.sessionStatus
      const sessions = ctx.sessions
      if (!status || typeof status.getSnapshot !== 'function' || typeof status.subscribe !== 'function') {
        console.warn('[waitless] uiSession.sessionStatus is unavailable; AI HUD updates are disabled.')
        return () => {}
      }

      let disposed = false
      let lastKey = ''
      let pushTimer = null
      let eventBinding = null
      let eventWatchId = null
      let eventRelease = null
      const starts = new Map()
      const wasRunning = new Map()
      const finished = new Map()

      shared.focus = null
      shared.clearFinished = () => { finished.clear() }

      function clip(value, max) {
        let text = String(value === undefined || value === null ? '' : value)
        if (typeof text.toWellFormed === 'function') text = text.toWellFormed()
        text = text.replace(/\s+/g, ' ').trim()
        const chars = Array.from(text)
        return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text
      }

      function listSnapshot() {
        try { return sessions && sessions.list && typeof sessions.list.getSnapshot === 'function' ? sessions.list.getSnapshot() : null } catch { return null }
      }

      function bindingOf(id) {
        if (!id) return null
        try { return sessions && typeof sessions.binding === 'function' ? sessions.binding(id) : null } catch { return null }
      }

      function entriesOf(id) {
        try {
          const binding = bindingOf(id)
          const entries = binding && binding.eventSource && typeof binding.eventSource.getSnapshot === 'function'
            ? binding.eventSource.getSnapshot().entries
            : null
          return Array.isArray(entries) ? entries : []
        } catch { return [] }
      }

      function summarizeTodos(todos) {
        if (!Array.isArray(todos)) return null
        let completed = 0
        let inProgress = ''
        for (const todo of todos) {
          if (!todo) continue
          if (todo.status === 'completed') completed += 1
          else if (!inProgress && todo.status === 'in_progress' && typeof todo.content === 'string') inProgress = todo.content
        }
        return { total: todos.length, completed, inProgress }
      }

      function analyze(entries) {
        let lastTurnEnd = null
        let lastMeaningful = null
        let lastTodo = null
        for (let i = entries.length - 1; i >= 0; i--) {
          const entry = entries[i]
          const ev = entry && entry.event
          if (!ev || typeof ev.type !== 'string') continue
          if (!lastTurnEnd && ev.type === 'turn/end') lastTurnEnd = ev
          if (!lastTodo && ev.type === 'todo/write' && ev.data && Array.isArray(ev.data.todos)) lastTodo = ev.data.todos
          if (!lastMeaningful && ['turn/start', 'step/start', 'assistant/live-chunk', 'assistant/message', 'assistant/attempt', 'tool/call', 'todo/write'].includes(ev.type)) lastMeaningful = ev
          if (lastTurnEnd && lastTodo && lastMeaningful) break
        }

        const resultSeen = new Set()
        let activeTool = null
        for (let i = entries.length - 1; i >= 0; i--) {
          const entry = entries[i]
          const ev = entry && entry.event
          if (!ev || typeof ev.type !== 'string') continue
          if (ev.type === 'turn/end') break
          if (ev.type === 'tool/result') {
            const source = ev.data && ev.data.message && ev.data.message.source
            const callId = source && source.callId !== undefined ? source.callId : (ev.data && ev.data.callId)
            if (callId !== undefined && callId !== null) resultSeen.add(String(callId))
          } else if (ev.type === 'tool/call') {
            const callId = String((ev.data && ev.data.callId) || '')
            if (callId && !resultSeen.has(callId)) {
              activeTool = {
                name: String((ev.data && ev.data.name) || ''),
                arguments: String((ev.data && ev.data.arguments) || ''),
              }
              break
            }
          }
        }

        return { lastTurnEnd, lastMeaningful, todos: summarizeTodos(lastTodo), activeTool }
      }

      function toolLabel(name) {
        const n = String(name || '')
        if (n === 'read') return '正在读取文件'
        if (n === 'read_image') return '正在查看图片'
        if (n === 'grep' || n === 'glob' || n.endsWith('_inspect')) return '正在搜索'
        if (n === 'write') return '正在写入文件'
        if (n === 'edit' || n === 'apply_patch') return '正在修改代码'
        if (['bash', 'pwsh', 'exec_command', 'write_stdin'].includes(n) || n.startsWith('terminal_')) return '正在运行命令'
        if (n === 'run_code') return '正在执行代码'
        if (n === 'web_search') return '正在搜索网页'
        if (n === 'web_fetch') return '正在读取网页'
        if (n === 'subagent' || n.startsWith('subagent_')) return '正在调度子代理'
        if (['todo_write', 'create_goal', 'update_goal', 'get_goal'].includes(n)) return '正在更新计划'
        if (n === 'ask_user_question' || n === 'request_user_input') return '正在提问'
        return n ? '正在调用 ' + clip(n, 24) : '正在调用工具'
      }

      function toolTarget(rawArgs) {
        if (typeof rawArgs !== 'string' || !rawArgs) return ''
        let args
        try { args = JSON.parse(rawArgs) } catch { return '' }
        if (!args || typeof args !== 'object') return ''
        const keys = ['command', 'cmd', 'file_path', 'path', 'query', 'pattern', 'url', 'description', 'title', 'prompt', 'question']
        for (const key of keys) {
          let value = args[key]
          if (Array.isArray(value)) value = value.join(', ')
          if (typeof value === 'string' && value.trim()) {
            let text = value.replace(/\s+/g, ' ').trim()
            if (text.length > 42) text = text.slice(0, 41) + '…'
            return text
          }
        }
        return ''
      }

      function pendingDetail(pending, entries) {
        let detail = '需要你处理请求'
        const kind = pending && pending.kind
        if (kind === 'approval') detail = '需要你确认操作'
        else if (kind === 'plan-review') detail = '需要你确认计划'
        else if (kind === 'question') detail = '需要你回答问题'
        const info = analyze(entries)
        if (info.activeTool) detail += ' · ' + toolLabel(info.activeTool.name)
        if (info.todos && info.todos.total > 0) detail += ' · ' + info.todos.completed + '/' + info.todos.total
        return detail
      }

      function describeRunning(entries) {
        const info = analyze(entries)
        let detail = ''
        if (info.activeTool) {
          detail = toolLabel(info.activeTool.name)
          const target = toolTarget(info.activeTool.arguments)
          if (target) detail += ' · ' + target
        } else if (info.todos && info.todos.inProgress) {
          detail = '正在处理：' + clip(info.todos.inProgress, 38)
        } else {
          const type = info.lastMeaningful && info.lastMeaningful.type
          if (type === 'assistant/live-chunk' || type === 'assistant/message') detail = 'AI 正在回复'
          else if (type === 'step/start') detail = 'AI 正在思考'
          else if (type === 'todo/write') detail = 'AI 正在更新计划'
          else detail = 'AI 正在处理任务'
        }
        if (info.todos && info.todos.total > 0) detail += ' · ' + info.todos.completed + '/' + info.todos.total
        return clip(detail, 160)
      }

      function describeFinished(id, entries) {
        const info = analyze(entries)
        const reason = info.lastTurnEnd && info.lastTurnEnd.data ? info.lastTurnEnd.data.reason : null
        const kind = reason && reason.kind
        let state = 'done'
        let detail = '本轮已完成'
        if (kind === 'error') {
          state = 'failed'
          const message = reason.error && (reason.error.message || reason.error.code)
          detail = '执行失败：' + clip(message || '查看会话', 56)
        } else if (kind === 'aborted') {
          state = 'cancelled'
          detail = '已取消'
        } else if (kind === 'interrupted') {
          state = 'failed'
          detail = '任务中断，查看会话'
        } else if (kind === 'blocked') {
          state = 'failed'
          detail = '任务被阻塞，查看会话'
        } else if (kind === 'max-tokens') {
          state = 'failed'
          detail = '达到输出上限'
        } else if (!reason) {
          try {
            const snap = bindingOf(id) && bindingOf(id).session && typeof bindingOf(id).session.getSnapshot === 'function'
              ? bindingOf(id).session.getSnapshot()
              : null
            if (snap && snap.lastAgentError) {
              state = 'failed'
              detail = '执行失败：' + clip(snap.lastAgentError, 56)
            }
          } catch {}
        }
        if (info.todos && info.todos.total > 0) detail += ' · ' + info.todos.completed + '/' + info.todos.total
        return { state, detail: clip(detail, 160) }
      }

      function currentSessionId(list) {
        const byId = list && list.byId ? list.byId : null
        if (!byId) return null
        if (list && Array.isArray(list.ids)) {
          for (const id of list.ids) {
            const summary = byId[id]
            if (summary && summary.retainedBy && (summary.retainedBy.mainView || 0) > 0) return id
          }
        }
        for (const id of Object.keys(byId)) {
          const summary = byId[id]
          if (summary && summary.retainedBy && (summary.retainedBy.mainView || 0) > 0) return id
        }
        return null
      }

      function syncEventWatch(id) {
        const binding = bindingOf(id)
        if (binding === eventBinding && id === eventWatchId) return
        if (typeof eventRelease === 'function') {
          try { eventRelease() } catch {}
        }
        eventRelease = null
        eventBinding = binding
        eventWatchId = id
        if (binding && binding.eventSource && typeof binding.eventSource.subscribe === 'function') {
          try { eventRelease = binding.eventSource.subscribe(schedulePush) } catch { eventRelease = null }
        }
      }

      function build() {
        const now = Date.now()
        const snapshot = status.getSnapshot()
        const list = listSnapshot()
        const byId = list && list.byId ? list.byId : {}
        const ids = []
        if (list && Array.isArray(list.ids) && list.ids.length > 0) {
          for (const id of list.ids) if (!ids.includes(id)) ids.push(id)
        }
        if (snapshot && typeof snapshot.forEach === 'function') {
          snapshot.forEach((value, id) => { if (!ids.includes(id)) ids.push(id) })
        }
        const statusOf = (id) => {
          try {
            if (snapshot && typeof snapshot.get === 'function') return snapshot.get(id) || {}
            let found = null
            if (snapshot && typeof snapshot.forEach === 'function') snapshot.forEach((value, key) => { if (key === id) found = value })
            return found || {}
          } catch { return {} }
        }

        let running = 0
        let pending = 0
        let unread = 0
        const active = new Set()
        const infos = []
        for (const id of ids) {
          const st = statusOf(id)
          const summary = byId[id] || {}
          const isRunning = st.running === true || (st.running === undefined && summary.running === true)
          const pendingInteraction = st.pendingInteraction || null
          const isUnread = st.completionUnread === true
          if (pendingInteraction) pending += 1
          if (isUnread) unread += 1
          if (isRunning) {
            running += 1
            active.add(id)
            if (!starts.has(id)) starts.set(id, now)
          }
          if (isRunning) {
            wasRunning.set(id, true)
            finished.delete(id)
          } else {
            if (wasRunning.get(id) === true) finished.set(id, { at: now })
            wasRunning.set(id, false)
          }
          infos.push({
            id, summary, st,
            running: isRunning,
            pending: pendingInteraction,
            unread: isUnread,
            updatedAt: Number(summary.updatedAt) || 0,
          })
        }

        for (const id of Array.from(starts.keys())) if (!active.has(id)) starts.delete(id)
        for (const [id, marker] of Array.from(finished.entries())) {
          if (!ids.includes(id) || now - marker.at > 15 * 60 * 1000) finished.delete(id)
        }

        const currentId = currentSessionId(list)
        for (const info of infos) {
          info.rank = info.pending ? 30 : info.running ? 20 : (info.unread || finished.has(info.id)) ? 10 : 0
        }
        infos.sort((a, b) => {
          if (b.rank !== a.rank) return b.rank - a.rank
          const ac = a.id === currentId ? 1 : 0
          const bc = b.id === currentId ? 1 : 0
          if (bc !== ac) return bc - ac
          return b.updatedAt - a.updatedAt
        })
        let focus = infos[0] || null
        if (focus && focus.rank === 0) {
          const currentInfo = infos.find((info) => info.id === currentId)
          if (currentInfo) focus = currentInfo
        }

        syncEventWatch(focus ? focus.id : null)
        let focusPayload = null
        if (focus) {
          const entries = entriesOf(focus.id)
          let state = 'idle'
          let detail = ''
          if (focus.pending) {
            state = 'needs-you'
            detail = pendingDetail(focus.pending, entries)
          } else if (focus.running) {
            state = 'working'
            detail = describeRunning(entries)
          } else if (focus.unread || finished.has(focus.id)) {
            const ended = describeFinished(focus.id, entries)
            state = ended.state
            detail = ended.detail
          }
          const title = clip(focus.summary.displayTitle || focus.summary.title || '', 80)
          focusPayload = { id: focus.id, state, title, detail: clip(detail, 180) }
        }
        shared.focus = focusPayload

        let startedAt = 0
        if (running > 0) {
          for (const value of starts.values()) {
            if (!startedAt || value < startedAt) startedAt = value
          }
        }
        return { running, pending, unread, startedAt, focus: focusPayload }
      }

      function schedulePush() {
        if (disposed || pushTimer) return
        pushTimer = setTimeout(() => {
          pushTimer = null
          void push(false)
        }, 220)
      }

      async function push(force) {
        if (disposed) return
        const payload = build()
        const key = JSON.stringify(payload)
        if (!force && key === lastKey) return
        lastKey = key
        try {
          await fetch(API + '/radar', {
            method: 'POST',
            headers: HEADERS,
            body: JSON.stringify(payload),
            cache: 'no-store',
            keepalive: true,
          })
        } catch {
          // The Host route may not be ready yet or DSH may be shutting down.
        }
      }

      let releaseStatus = () => {}
      let releaseList = () => {}
      try { releaseStatus = status.subscribe(schedulePush) || (() => {}) } catch {}
      try {
        if (sessions && sessions.list && typeof sessions.list.subscribe === 'function') {
          releaseList = sessions.list.subscribe(schedulePush) || (() => {})
        }
      } catch {}
      void push(true)
      const heartbeat = setInterval(() => { void push(true) }, 2000)

      return () => {
        disposed = true
        clearInterval(heartbeat)
        if (pushTimer) clearTimeout(pushTimer)
        if (typeof releaseStatus === 'function') { try { releaseStatus() } catch {} }
        if (typeof releaseList === 'function') { try { releaseList() } catch {} }
        if (typeof eventRelease === 'function') { try { eventRelease() } catch {} }
        eventRelease = null
        eventBinding = null
        shared.focus = null
        shared.clearFinished = () => {}
      }
    }

    let toastTimer = null

    function clearErrorToast() {
      if (toastTimer) {
        clearTimeout(toastTimer)
        toastTimer = null
      }
      try {
        const el = document.getElementById('waitless-toast')
        if (el && el.parentNode) el.parentNode.removeChild(el)
      } catch {}
    }

    function showErrorToast(message) {
      try {
        let el = document.getElementById('waitless-toast')
        if (!el) {
          el = document.createElement('div')
          el.id = 'waitless-toast'
          el.setAttribute('role', 'alert')
          el.addEventListener('click', clearErrorToast)
          document.body.appendChild(el)
        }
        el.textContent = '等待舱打开失败：' + message + '（点击关闭）'
        if (toastTimer) clearTimeout(toastTimer)
        toastTimer = setTimeout(clearErrorToast, 15000)
      } catch {}
    }

    function CabinButton(props) {
      const [phase, setPhase] = useState('idle')
      const [hint, setHint] = useState('打开等待舱：刷真实抖音，同时看 AI 进度')
      const resetTimer = useRef(null)
      useEffect(() => () => {
        if (resetTimer.current) clearTimeout(resetTimer.current)
      }, [])

      const onClick = async () => {
        if (phase === 'busy') return
        setPhase('busy')
        setHint('正在打开等待舱…')
        try {
          await props.open()
          clearErrorToast()
          setPhase('idle')
          setHint('等待舱已打开')
        } catch (error) {
          setPhase('error')
          const message = (error && error.message) ? error.message : '未知错误'
          setHint('打开失败：' + message)
          showErrorToast(message)
          console.error('[waitless] open failed:', error)
          if (resetTimer.current) clearTimeout(resetTimer.current)
          resetTimer.current = setTimeout(() => {
            setPhase('idle')
            setHint('打开等待舱：刷真实抖音，同时看 AI 进度')
          }, 5000)
        }
      }

      const label = phase === 'busy' ? '打开中…' : phase === 'error' ? '打开失败' : '边等边看'
      return h('button', {
        type: 'button',
        className: 'ww-cabin-button',
        'data-state': phase,
        title: hint,
        'aria-label': hint,
        disabled: phase === 'busy',
        onClick,
      },
        h('span', { className: 'ww-cabin-dot', 'aria-hidden': 'true' }),
        h('span', null, label),
      )
    }

    function WaitlessPage(props) {
      const [phase, setPhase] = useState('opening')
      const [error, setError] = useState('')
      const stageRef = useRef(null)

      useEffect(() => {
        let cancelled = false
        let layoutTimer = null
        let statusTimer = null
        let lastBoundsKey = ''
        let layoutFailures = 0

        async function start() {
          try {
            await props.openCabin()
            if (cancelled) {
              void props.hidePanel()
              return
            }
            setPhase('ready')

            const pump = async () => {
              if (cancelled) return
              const el = stageRef.current
              if (!el) return
              const rect = el.getBoundingClientRect()
              const left = Math.max(0, Math.round(rect.left))
              const top = Math.max(0, Math.round(rect.top))
              const right = Math.min(window.innerWidth, Math.round(rect.right))
              const bottom = Math.min(window.innerHeight, Math.round(rect.bottom))
              const width = right - left
              const height = bottom - top
              if (width < 3 || height < 3) return
              const key = left + ',' + top + ',' + width + ',' + height
              if (key === lastBoundsKey) return
              try {
                await props.layoutPanel([left, top, width, height])
                lastBoundsKey = key
                layoutFailures = 0
              } catch (err) {
                lastBoundsKey = ''
                layoutFailures += 1
                if (layoutFailures >= 4 && !cancelled) {
                  if (layoutTimer) { clearInterval(layoutTimer); layoutTimer = null }
                  if (statusTimer) { clearInterval(statusTimer); statusTimer = null }
                  const reason = (err && err.message) ? err.message : 'layout 请求失败'
                  const message = '等待舱主面板接口没有响应：' + reason + '。请完全退出并重新启动 DSH 后再点「边等边看」。'
                  setPhase('error')
                  setError(message)
                  try { props.notifyError(message) } catch {}
                  try { void props.hidePanel() } catch {}
                }
              }
            }

            void pump()
            layoutTimer = setInterval(() => { void pump() }, 180)
            statusTimer = setInterval(async () => {
              if (cancelled) return
              const status = await props.pollPanel()
              if (cancelled) return
              if (status && status.returnRequested) {
                trace('poll:return-requested')
                props.handleHudReturn()
              }
            }, 250)
          } catch (err) {
            if (cancelled) return
            const message = (err && err.message) ? err.message : '未知错误'
            setPhase('error')
            setError(message)
            try { props.notifyError(message) } catch {}
            try { void props.hidePanel() } catch {}
          }
        }

        void start()
        return () => {
          cancelled = true
          if (layoutTimer) clearInterval(layoutTimer)
          if (statusTimer) clearInterval(statusTimer)
          void props.hidePanel()
        }
      }, [])

      return h('div', { className: 'ww-page' },
        h('div', { className: 'ww-stage', ref: stageRef },
          phase === 'error'
            ? h('div', { className: 'ww-stage-card' },
                h('div', { className: 'ww-stage-title' }, '等待舱打开失败'),
                h('div', { className: 'ww-stage-message' }, error),
                h('button', { type: 'button', className: 'ww-stage-retry', onClick: props.leavePanel }, '返回会话'))
            : h('div', { className: 'ww-stage-note' }, phase === 'opening' ? '正在打开抖音…' : '')
        )
      )
    }

    function apply(ctx) {
      const cabin = {
        id: null,
        opening: null,
        titleObserver: null,
        previousTitle: null,
      }
      const shared = { focus: null, clearFinished: () => {} }
      let radarStop = null

      function startRadar() {
        if (radarStop) return
        radarStop = installRadarBridge(ctx, shared)
      }

      function stopRadar() {
        if (!radarStop) return
        const stop = radarStop
        radarStop = null
        try { stop() } catch {}
      }

      ctx.effect(() => {
        const style = document.createElement('style')
        style.setAttribute('data-waitless', '')
        style.textContent = [
          '.ww-cabin-button{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 9px;border-radius:999px;',
          'border:1px solid currentColor;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:1;',
          'cursor:pointer;opacity:.82;white-space:nowrap;flex:0 0 auto}',
          '.ww-cabin-button:hover{opacity:1}',
          '.ww-cabin-button:focus-visible{outline:2px solid #60a5fa;outline-offset:2px}',
          '.ww-cabin-button:disabled{cursor:progress;opacity:.55}',
          '.ww-cabin-button[data-state="error"]{color:#f87171}',
          '.ww-cabin-dot{width:6px;height:6px;border-radius:50%;background:#60a5fa;display:inline-block}',
          '.ww-cabin-button[data-state="error"] .ww-cabin-dot{background:#f87171}',
          '#waitless-toast{position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:99999;max-width:min(760px,82vw);padding:10px 16px;border-radius:10px;',
          'background:#3b1217;color:#fecaca;border:1px solid #f87171;font-size:13px;line-height:1.5;box-shadow:0 8px 24px rgba(0,0,0,.35);',
          'cursor:pointer;white-space:pre-wrap;word-break:break-word}',
          '.ww-page{display:flex;flex:1 1 auto;width:100%;height:100%;min-width:0;min-height:0;background:#05080F}',
          '.ww-stage{display:flex;align-items:center;justify-content:center;flex:1 1 auto;width:100%;min-height:0;overflow:hidden;background:#05080F;color:#94a3b8}',
          '.ww-stage-note{font-size:13px;color:#94a3b8;opacity:.85}',
          '.ww-stage-card{max-width:560px;padding:18px 20px;border-radius:12px;background:#111827;border:1px solid #334155;color:#cbd5e1;font-size:13px;line-height:1.6}',
          '.ww-stage-title{font-size:15px;font-weight:600;color:#fecaca;margin-bottom:6px}',
          '.ww-stage-message{white-space:pre-wrap;word-break:break-word;margin-bottom:12px}',
          '.ww-stage-retry{height:28px;padding:0 12px;border-radius:8px;border:1px solid #64748b;background:#1e293b;color:#e2e8f0;cursor:pointer}',
          '.ww-stage-retry:hover{background:#334155}',
        ].join('')
        document.head.appendChild(style)
        return () => { style.remove() }
      }, 'waitless: styles')

      function claimTitle(id) {
        restoreTitle()
        cabin.previousTitle = document.title
        const wanted = TITLE_PREFIX + id
        document.title = wanted
        const observer = new MutationObserver(() => {
          if (document.title === wanted) return
          cabin.previousTitle = document.title
          document.title = wanted
        })
        observer.observe(document.head || document.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
        })
        cabin.titleObserver = observer
      }

      function restoreTitle() {
        if (cabin.titleObserver) {
          try { cabin.titleObserver.disconnect() } catch {}
          cabin.titleObserver = null
        }
        if (cabin.previousTitle !== null && cabin.previousTitle !== undefined) {
          const previous = cabin.previousTitle
          cabin.previousTitle = null
          try {
            if (document.title.startsWith(TITLE_PREFIX)) document.title = previous
          } catch {}
        }
      }

      async function openCabin() {
        if (cabin.opening) return cabin.opening
        cabin.opening = (async () => {
          startRadar()
          if (cabin.id) {
            try {
              const reused = await callPanel('show', cabin.id)
              if (reused && typeof reused.id === 'string') cabin.id = reused.id
              return reused
            } catch (error) {
              if (!error || (error.code !== 'PANEL_MISSING' && error.code !== 'HTTP_410')) throw error
              cabin.id = null
            }
          }

          const id = makeId()
          claimTitle(id)
          try {
            const opened = await withTimeout(callPanel('open', id), 12000)
            cabin.id = (opened && typeof opened.id === 'string') ? opened.id : id
            return opened
          } finally {
            restoreTitle()
          }
        })().finally(() => { cabin.opening = null })
        return cabin.opening
      }

      async function sendLayout(bounds) {
        if (!cabin.id) {
          const error = new Error('等待舱尚未打开。')
          error.code = 'NOT_OPEN'
          throw error
        }
        return callPanel('layout', cabin.id, bounds)
      }

      async function hideHelper() {
        stopRadar()
        trace('hide:before')
        try { shared.clearFinished() } catch {}
        const id = cabin.id
        if (!id) { trace('hide:no-id'); return }
        try { await callPanel('hide', id) } catch {}
        trace('hide:after')
      }

      async function pollPanel() {
        const id = cabin.id
        if (!id) return null
        try { return await callPanel('status', id) } catch { return null }
      }

      function leavePanel() {
        try { ctx.layout.selectPanel(null) } catch {}
      }

      function handleHudReturn() {
        stopRadar()
        trace('hud-return:before-panel')
        leavePanel()
        trace('hud-return:after-panel')
      }

      function openWaitPanel() {
        if (!ctx.layout || typeof ctx.layout.selectPanel !== 'function') {
          throw new Error('当前 DSH 界面没有主面板切换服务。')
        }
        ctx.layout.selectPanel(PANEL_ID)
      }

      const onPageHide = () => {
        stopRadar()
        restoreTitle()
        const id = cabin.id
        cabin.id = null
        void closeHelper(id, true)
      }

      ctx.effect(() => {
        window.addEventListener('pagehide', onPageHide)
        return () => {
          window.removeEventListener('pagehide', onPageHide)
          stopRadar()
          restoreTitle()
          const id = cabin.id
          cabin.id = null
          void closeHelper(id, true)
        }
      }, 'waitless: cabin lifecycle')


      ctx.effect(
        () => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          inject: () => ({
            openCabin,
            layoutPanel: sendLayout,
            hidePanel: hideHelper,
            pollPanel,
            leavePanel,
            handleHudReturn,
            notifyError: showErrorToast,
          }),
        }, WaitlessPage)),
        'waitless: embedded main panel',
      )

      ctx.effect(
        () => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'waitless-cabin',
          order: 16,
          inject: () => ({ open: openWaitPanel }),
        }, CabinButton)),
        'waitless: header entry',
      )
    }

    return {
      inject: ['slots', 'uiSession', 'layout', 'sessions'],
      apply,
    }
  },
})
