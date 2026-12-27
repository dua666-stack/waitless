import { createNativePanels, isPanelId, logEvent } from './native-panel.js'

const PREFIX = '/waitless'
const API = PREFIX + '/api/'
const HEADER = 'x-waitless'
const MAX_BODY = 8 * 1024
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

function sendJson(res, status, body) {
  if (res.writableEnded) return
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function isLoopbackHost(value) {
  return typeof value === 'string' && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/i.test(value)
}

async function readJson(req) {
  const parts = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) {
      const error = new Error('请求体过大。')
      error.code = 'TOO_LARGE'
      throw error
    }
    parts.push(chunk)
  }
  if (parts.length === 0) return {}
  try {
    const value = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      const error = new Error('JSON 顶层需要是对象。')
      error.code = 'BAD_JSON'
      throw error
    }
    return value
  } catch (error) {
    if (error.code === 'BAD_JSON') throw error
    const wrapped = new Error('请求体不是有效 JSON。')
    wrapped.code = 'BAD_JSON'
    throw wrapped
  }
}

function clampInt(value, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.max(min, Math.min(max, Math.trunc(number)))
}

const FOCUS_STATES = new Set(['working', 'needs-you', 'done', 'failed', 'cancelled', 'idle'])

function radarText(value, max) {
  if (typeof value !== 'string') return ''
  let text = typeof value.toWellFormed === 'function' ? value.toWellFormed() : value
  text = text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(text)
  return chars.length > max ? chars.slice(0, max).join('') : text
}

function encodeRadarText(value) {
  try { return encodeURIComponent(value) } catch { return '' }
}

export function radarLine(body) {
  let startedAt = clampInt(body.startedAt, 0, Number.MAX_SAFE_INTEGER)
  const now = Date.now()
  if (startedAt > now + 60000 || startedAt < now - 7 * 24 * 3600 * 1000) startedAt = 0
  const rawFocus = body.focus && typeof body.focus === 'object' && !Array.isArray(body.focus) ? body.focus : null
  const focusState = rawFocus && FOCUS_STATES.has(rawFocus.state) ? rawFocus.state : ''
  const focusTitle = radarText(rawFocus && rawFocus.title, 80)
  const focusDetail = radarText(rawFocus && rawFocus.detail, 180)
  return [
    'radar',
    'running=' + clampInt(body.running, 0, 999),
    'pending=' + clampInt(body.pending, 0, 999),
    'unread=' + clampInt(body.unread, 0, 999),
    'started=' + startedAt,
    'at=' + now,
    'focus_state=' + encodeRadarText(focusState),
    'focus_title=' + encodeRadarText(focusTitle),
    'focus_detail=' + encodeRadarText(focusDetail),
  ].join(' ')
}

/**
 * The DSH Host runs plugins in a Node child process. This endpoint must only be
 * reachable from the local desktop GUI, never from a website opened in the same
 * browser session. Requiring loopback, fetch metadata, and a custom header is
 * the same fence the stock Douyin plugin uses for its panel route.
 */
function isAllowed(req) {
  if (!LOOPBACK.has(req.socket?.remoteAddress || '')) return false
  if (!isLoopbackHost(req.headers.host)) return false
  const site = req.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return false
  return true
}

async function handle(req, res, ctx, panels) {
  if (!isAllowed(req)) {
    sendJson(res, 403, { ok: false, error: { code: 'FORBIDDEN', message: '只接受本机 DSH 页面发起的请求。' } })
    return
  }

  // If this composition has a connection admission service, honor its verdict
  // before our own endpoint rules. Its exact rejection payload is owned by DSH;
  // this plugin answers with a stable, non-leaky status.
  const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
  if (connection && typeof connection.requestRejection === 'function') {
    let rejected
    try { rejected = connection.requestRejection(req) } catch { rejected = true }
    if (rejected !== undefined) {
      sendJson(res, 403, { ok: false, error: { code: 'NOT_ADMITTED', message: '请求未被宿主准入。' } })
      return
    }
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const action = url.pathname.startsWith(API) ? url.pathname.slice(API.length) : ''

  if (action === 'health') {
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: { code: 'METHOD', message: 'Use GET.' } })
    sendJson(res, 200, { ok: true, name: 'waitless', protocol: 1, platform: process.platform })
    return
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD', message: 'Use POST.' } })
    return
  }
  if (req.headers[HEADER] !== '1') {
    sendJson(res, 403, { ok: false, error: { code: 'HEADER', message: '缺少插件请求标记。' } })
    return
  }
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    sendJson(res, 415, { ok: false, error: { code: 'CONTENT_TYPE', message: '请求体需要 application/json。' } })
    return
  }

  let body
  try { body = await readJson(req) } catch (error) {
    const status = error.code === 'TOO_LARGE' ? 413 : 400
    sendJson(res, status, { ok: false, error: { code: error.code || 'BAD_BODY', message: error.message || '请求体无效。' } })
    return
  }

  if (action === 'trace') {
    const step = typeof body.step === 'string' ? body.step.replace(/[\r\n]+/g, ' ').slice(0, 160) : ''
    logEvent('client-trace ' + step)
    sendJson(res, 200, { ok: true })
    return
  }

  if (action === 'radar') {
    let line
    try {
      line = radarLine(body)
    } catch (error) {
      logEvent('radar-failed error=' + (error && error.message ? error.message : 'unknown'))
      sendJson(res, 400, { ok: false, error: { code: 'BAD_RADAR', message: '状态上报格式无效。' } })
      return
    }
    panels.setRadar(line)
    sendJson(res, 200, { ok: true, at: Date.now() })
    return
  }

  if (action === 'panel') {
    const id = typeof body.id === 'string' ? body.id : ''
    const command = typeof body.action === 'string' ? body.action : ''
    if (!isPanelId(id)) {
      sendJson(res, 400, { ok: false, error: { code: 'BAD_ID', message: '面板 ID 需要标准 UUID。' } })
      return
    }
    try {
      if (command === 'open') {
        const result = await panels.open(id)
        const alive = result.state === 'attached' || result.state === 'ready' || result.state === 'opening'
        logEvent('panel-open id=' + result.id + ' state=' + result.state + ' alive=' + alive + (result.error ? ' error=' + result.error : ''))
        if (!alive) {
          sendJson(res, 503, { ok: false, id: result.id, state: result.state, error: { code: 'HELPER_FAILED', message: result.error || '等待舱启动失败。' } })
        } else {
          sendJson(res, 200, { ok: true, ...result, id: result.id })
        }
        return
      }
      if (command === 'layout') {
        const bounds = body.bounds
        const valid = Array.isArray(bounds)
          && bounds.length === 4
          && bounds.every((value) => Number.isInteger(value) && value >= 0 && value <= 65535)
        if (!valid) {
          sendJson(res, 400, { ok: false, error: { code: 'BAD_BOUNDS', message: 'bounds 需要四个非负整数。' } })
          return
        }
        sendJson(res, 200, { ok: true, ...panels.layout(id, bounds) })
        return
      }
      if (command === 'show') {
        sendJson(res, 200, { ok: true, ...panels.show(id) })
        return
      }
      if (command === 'hide') {
        sendJson(res, 200, { ok: true, ...panels.hide(id) })
        return
      }
      if (command === 'close') {
        panels.close(id)
        sendJson(res, 200, { ok: true })
        return
      }
      if (command === 'status') {
        sendJson(res, 200, { ok: true, ...panels.status(id) })
        return
      }
      sendJson(res, 400, { ok: false, error: { code: 'BAD_ACTION', message: '未知的等待舱动作。' } })
    } catch (error) {
      logEvent('panel-failed action=' + command + ' id=' + id + ' code=' + (error.code || '') + ' error=' + (error.message || '') + (error.stack ? ' stack=' + String(error.stack).slice(0, 800) : ''))
      if (error.code === 'PANEL_MISSING') {
        sendJson(res, 410, { ok: false, error: { code: error.code, message: error.message } })
      } else if (error.code === 'UNSUPPORTED_PLATFORM') {
        sendJson(res, 501, { ok: false, error: { code: error.code, message: error.message } })
      } else {
        console.error('[waitless] panel request failed:', error)
        sendJson(res, 503, { ok: false, error: { code: error.code || 'HELPER_ERROR', message: error.message || '等待舱启动失败。' } })
      }
    }
    return
  }

  sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '未知接口。' } })
}

export const inject = ['webServer']

export function apply(ctx) {
  const panels = createNativePanels()
  ctx.effect(() => {
    let unregister
    const heartbeat = setInterval(() => logEvent('host-alive'), 15000)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()
    try {
      unregister = ctx.webServer.register({
        kind: 'prefix',
        path: PREFIX,
        handler: (req, res) => {
          Promise.resolve(handle(req, res, ctx, panels)).catch((error) => {
            console.error('[waitless] route failed:', error)
            logEvent('route-failed ' + (error?.stack || error))
            try {
              if (!res.headersSent) {
                sendJson(res, 503, { ok: false, error: { code: 'ROUTE_FAILED', message: '等待舱路由处理失败。' } })
              } else if (!res.writableEnded) {
                res.end()
              }
            } catch { /* the browser connection is already gone */ }
          })
        },
      })
    } catch (error) {
      clearInterval(heartbeat)
      panels.dispose()
      throw error
    }
    return () => {
      clearInterval(heartbeat)
      try { unregister?.() } catch { /* web server may already be closing */ }
      panels.dispose()
    }
  }, 'waitless: routes and native helper')
}
