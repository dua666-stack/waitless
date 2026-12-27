import { spawn } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const SOURCE_DIR = fileURLToPath(new URL('./native/win-x64/', import.meta.url))
const BINARIES = ['WaitlessDouyin.exe', 'Microsoft.Web.WebView2.Core.dll', 'WebView2Loader.dll']
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

function dshRoot() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function runtimeDir() {
  return process.env.DSH_WAITLESS_BIN || join(dshRoot(), 'waitless', 'bin')
}

function profileDir() {
  return process.env.DSH_WAITLESS_PROFILE || join(dshRoot(), 'waitless', 'douyin-profile')
}

function pluginLogFile() {
  return process.env.DSH_WAITLESS_LOG_FILE || join(dshRoot(), 'waitless', 'logs', 'plugin.log')
}

export function logEvent(message) {
  try {
    const file = pluginLogFile()
    mkdirSync(dirname(file), { recursive: true })
    try {
      if (statSync(file).size > 1024 * 1024) {
        const rotated = file + '.1'
        try { unlinkSync(rotated) } catch {}
        renameSync(file, rotated)
      }
    } catch {}
    const text = String(message ?? '').replace(/[\r\n]+/g, ' ').slice(0, 2000)
    appendFileSync(file, new Date().toISOString() + ' ' + text + '\n', 'utf8')
  } catch {}
}

/**
 * WebView2 refuses to start a browser process when the EXE lives inside the
 * workspace sandbox. Stage the native pieces under DSH_HOME instead, just like
 * the existing Douyin plugin stages under LocalAppData.
 */
function executable() {
  if (process.env.DSH_WAITLESS_HELPER) return process.env.DSH_WAITLESS_HELPER
  const dir = runtimeDir()
  mkdirSync(dir, { recursive: true })
  for (const name of BINARIES) {
    const from = join(SOURCE_DIR, name)
    const to = join(dir, name)
    if (!existsSync(from)) throw new Error('缺少原生组件 ' + name)
    let current = false
    try {
      current = existsSync(to)
        && statSync(to).size === statSync(from).size
        && statSync(to).mtimeMs >= statSync(from).mtimeMs
    } catch {
      current = false
    }
    if (!current) {
      try { copyFileSync(from, to) } catch { /* an in-use file is refreshed on a later open */ }
    }
  }
  const exe = join(dir, 'WaitlessDouyin.exe')
  if (!existsSync(exe)) throw new Error('WaitlessDouyin helper 暂存失败')
  return exe
}

function cleanError(error) {
  return String(error?.message ?? error ?? '未知错误').replace(/[\r\n]+/g, ' ').slice(0, 512)
}

function unsupported() {
  const error = new Error('等待舱当前只支持 Windows 桌面版 DSH。')
  error.code = 'UNSUPPORTED_PLATFORM'
  return error
}

/**
 * Manage the single native WebView2 helper that owns one Douyin window.
 * Protocol: the helper prints attached / ready / visibility / error lines,
 * and the Host writes show / hide / reload / close / radar lines to stdin.
 */
export function createNativePanels({
  platform = process.platform,
  launchView,
  attachTimeoutMs = 8000,
} = {}) {
  let panel = null
  let latestRadar = ''

  const launch = launchView ?? ((id) => spawn(executable(), [id, profileDir()], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  }))

  function snapshot(p) {
    return {
      id: p.id,
      state: p.state,
      visible: Boolean(p.visible),
      returnRequested: Boolean(p.returnRequested),
      error: p.error || '',
    }
  }

  function announce(p) {
    for (const waiter of [...p.waiters]) {
      try { waiter() } catch { /* waiter cleanup is its own job */ }
    }
  }

  function writeLine(p, line) {
    if (!p?.child?.stdin || p.child.stdin.destroyed || p.child.exitCode !== null) return
    try { p.child.stdin.write(line + '\n') } catch { /* the close handler reports a dead child */ }
  }

  function fail(p, message) {
    if (p.failed) return
    p.failed = true
    p.state = 'failed'
    p.error = cleanError(message)
    logEvent('helper-failed id=' + p.id + ' error=' + p.error + (p.stderrText ? ' stderr=' + cleanError(p.stderrText) : ''))
    announce(p)
  }

  function onLine(p, raw) {
    const line = String(raw ?? '').trim()
    if (!line) return
    logEvent('helper[' + p.id + '] ' + line.slice(0, 1200))
    if (line === 'attached') {
      if (p.state === 'opening') p.state = 'attached'
      announce(p)
    } else if (line === 'ready') {
      if (p.state !== 'failed') p.state = 'ready'
      announce(p)
    } else if (line === 'visibility shown' || line === 'visibility hidden') {
      p.visible = line === 'visibility shown'
      announce(p)
    } else if (line === 'return') {
      p.returnRequested = true
      announce(p)
    } else if (line.startsWith('error ')) {
      fail(p, line.slice(6))
    }
  }

  function start(id) {
    let child
    logEvent('spawn id=' + id + ' via=' + (process.env.DSH_WAITLESS_HELPER ? 'DSH_WAITLESS_HELPER' : runtimeDir()))
    try { child = launch(id) } catch (error) {
      logEvent('spawn-failed id=' + id + ' error=' + cleanError(error))
      throw Object.assign(new Error(cleanError(error)), { code: 'SPAWN_FAILED' })
    }
    const p = {
      id,
      child,
      state: 'opening',
      visible: false,
      returnRequested: false,
      error: '',
      stderr: '',
      waiters: [],
      closing: false,
      failed: false,
    }
    panel = p
    p.stderrText = ''
    logEvent('spawned id=' + id + ' pid=' + (child.pid ?? '?'))
    if (child.stdout) {
      child.stdout.setEncoding('utf8')
      createInterface({ input: child.stdout }).on('line', (line) => onLine(p, line))
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8')
      createInterface({ input: child.stderr }).on('line', (line) => {
        p.stderrText = (p.stderrText + line + '\n').slice(-2048)
        p.stderrLines = (p.stderrLines || 0) + 1
        if (p.stderrLines <= 30) logEvent('stderr[' + p.id + '] ' + line.slice(0, 1000))
      })
    }
    child.once('error', (error) => fail(p, error))
    child.once('close', (code, signal) => {
      if (panel === p) panel = null
      if (p.state !== 'failed' && !p.closing) {
        p.state = 'closed'
        p.error = cleanError(p.stderrText || ('等待舱进程已退出（' + (code ?? signal ?? 'unknown') + '）'))
      } else {
        p.state = 'closed'
      }
      logEvent('helper-exit id=' + p.id + ' code=' + (code ?? 'null') + ' signal=' + (signal ?? 'null') + ' state=' + p.state + (p.error ? ' error=' + p.error : ''))
      announce(p)
    })
    // stdin exists immediately even while the helper initializes its UI.
    if (latestRadar) writeLine(p, latestRadar)
    return p
  }

  function waitForAttach(p, timeout = attachTimeoutMs) {
    if (['attached', 'ready', 'failed', 'closed'].includes(p.state)) return Promise.resolve(snapshot(p))
    return new Promise((resolve) => {
      let finished = false
      const done = () => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        p.waiters = p.waiters.filter((waiter) => waiter !== finish)
        resolve(snapshot(p))
      }
      const finish = () => done()
      p.waiters.push(finish)
      const timer = setTimeout(done, timeout)
      if (typeof timer.unref === 'function') timer.unref()
    })
  }

  function closeCurrent() {
    const p = panel
    if (!p) return
    panel = null
    logEvent('close-request id=' + p.id)
    p.closing = true
    writeLine(p, 'close')
    const timer = setTimeout(() => {
      try { p.child.kill() } catch { /* already gone */ }
    }, 3000)
    if (typeof timer.unref === 'function') timer.unref()
    p.child.once('close', () => clearTimeout(timer))
  }

  function requirePanel() {
    if (!panel) {
      const error = new Error('等待舱尚未打开，请重新点击“边等边看”。')
      error.code = 'PANEL_MISSING'
      throw error
    }
    return panel
  }

  return {
    async open(id) {
      if (platform !== 'win32') throw unsupported()
      logEvent('open id=' + id)
      if (panel) {
        if (panel.state === 'failed') closeCurrent()
        else {
          panel.returnRequested = false
          writeLine(panel, 'show')
          if (panel.state === 'opening') await waitForAttach(panel)
          logEvent('open-reuse id=' + panel.id + ' state=' + panel.state)
          return snapshot(panel)
        }
      }
      const p = start(id)
      await waitForAttach(p)
      if (panel === p && (p.state === 'attached' || p.state === 'ready')) writeLine(p, 'show')
      logEvent('open-result id=' + p.id + ' state=' + p.state + (p.error ? ' error=' + p.error : ''))
      return snapshot(p)
    },

    show(id) {
      if (platform !== 'win32') throw unsupported()
      const p = requirePanel()
      if (p.state === 'failed' || p.state === 'closed') {
        const error = new Error(p.error || '等待舱已经退出，请重新打开。')
        error.code = 'PANEL_MISSING'
        throw error
      }
      p.returnRequested = false
      writeLine(p, 'show')
      return snapshot(p)
    },

    layout(id, bounds) {
      if (platform !== 'win32') throw unsupported()
      const p = requirePanel()
      if (p.state === 'failed' || p.state === 'closed') {
        const error = new Error(p.error || '等待舱已经退出，请重新打开。')
        error.code = 'PANEL_MISSING'
        throw error
      }
      if (id && p.id !== id) {
        const error = new Error('等待舱面板 ID 不匹配。')
        error.code = 'PANEL_MISSING'
        throw error
      }
      writeLine(p, bounds.map((value) => Math.round(value)).join(' '))
      return snapshot(p)
    },

    hide(id) {
      if (platform !== 'win32') throw unsupported()
      const p = requirePanel()
      if (p.state === 'failed' || p.state === 'closed') {
        const error = new Error(p.error || '等待舱已经退出。')
        error.code = 'PANEL_MISSING'
        throw error
      }
      writeLine(p, 'hide')
      return snapshot(p)
    },

    close(id) {
      if (panel && (!id || panel.id === id)) closeCurrent()
    },

    status(id) {
      if (!panel || (id && panel.id !== id)) {
        const error = new Error('等待舱进程已关闭。')
        error.code = 'PANEL_MISSING'
        throw error
      }
      return snapshot(panel)
    },

    setRadar(line) {
      latestRadar = line
      if (panel && panel.state !== 'failed') writeLine(panel, line)
    },

    get radar() { return latestRadar },

    dispose() {
      closeCurrent()
    },
  }
}

export const isPanelId = (id) => typeof id === 'string' && UUID.test(id)
