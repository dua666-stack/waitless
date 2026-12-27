const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { webcrypto } = require('node:crypto')

async function flush() { await new Promise((resolve) => setImmediate(resolve)) }

const source = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')
let loader = null
const window = {
  __ModuleLoader__: { load(def) { loader = def } },
  addEventListener() {},
  removeEventListener() {},
}
const calls = []
const listeners = []
const styles = []
const doc = {
  title: 'DSH original title',
  head: { appendChild(node) { styles.push(node) } },
  documentElement: {},
  createElement(tag) {
    return { tag, textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v }, remove() { this.removed = true } }
  },
}
class FakeMutationObserver {
  constructor(cb) { this.cb = cb }
  observe() {}
  disconnect() { this.disconnected = true }
}
const crypto = webcrypto
let snapshot = new Map([
  ['s1', { running: true, pendingInteraction: undefined, completionUnread: false }],
  ['s2', { running: false, pendingInteraction: undefined, completionUnread: false }],
])
let panelState = { opened: null, failShowOnce: false }
const fakeFetch = async (url, options = {}) => {
  const body = options.body ? JSON.parse(options.body) : null
  calls.push({ url, body, headers: options.headers || {} })
  if (url.endsWith('/radar')) return { ok: true, status: 200, json: async () => ({ ok: true }) }
  if (url.endsWith('/trace')) return { ok: true, status: 200, json: async () => ({ ok: true }) }
  if (url.endsWith('/panel')) {
    if (body.action === 'show' && panelState.failShowOnce) {
      panelState.failShowOnce = false
      return { ok: false, status: 410, json: async () => ({ ok: false, error: { code: 'PANEL_MISSING', message: 'gone' } }) }
    }
    if (body.action === 'open') {
      const id = body.id
      panelState.opened = id
      return { ok: true, status: 200, json: async () => ({ ok: true, id, state: 'attached', visible: true }) }
    }
    if (body.action === 'show') {
      return { ok: true, status: 200, json: async () => ({ ok: true, id: panelState.opened, state: 'attached', visible: true }) }
    }
    if (body.action === 'hide') return { ok: true, status: 200, json: async () => ({ ok: true, id: panelState.opened, state: 'attached' }) }
    if (body.action === 'layout') return { ok: true, status: 200, json: async () => ({ ok: true, id: panelState.opened, state: 'attached', returnRequested: false }) }
    if (body.action === 'status') return { ok: true, status: 200, json: async () => ({ ok: true, id: panelState.opened, state: 'attached', returnRequested: false, visible: true }) }
    if (body.action === 'close') return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  throw new Error('unexpected fetch ' + url)
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let eventEntries = [
  { type: 'event', event: { type: 'turn/start', data: { turn: 1 } } },
  { type: 'event', event: { type: 'todo/write', data: { todos: [
    { content: '定位问题', status: 'completed' },
    { content: '修复登录', status: 'in_progress' },
    { content: '回归测试', status: 'pending' },
  ] } } },
  { type: 'event', event: { type: 'tool/call', data: { turn: 1, step: 1, callId: 'call-1', name: 'bash', arguments: '{"command":"npm test"}' } } },
]
const eventListeners = []
const eventSource = {
  getSnapshot() { return { entries: eventEntries, hasMore: false, revision: 1, change: { kind: 'history' } } },
  subscribe(fn) { eventListeners.push(fn); return () => { const i = eventListeners.indexOf(fn); if (i >= 0) eventListeners.splice(i, 1) } },
}
const sessionListListeners = []
const sessionListSnapshot = {
  ids: ['s1', 's2'],
  byId: {
    s1: { id: 's1', displayTitle: '登录修复', title: '登录修复', running: true, retainedBy: { mainView: 1 }, updatedAt: 2000 },
    s2: { id: 's2', displayTitle: '资料整理', title: '资料整理', running: false, retainedBy: {}, updatedAt: 1000 },
  },
}
const sessions = {
  list: {
    getSnapshot() { return sessionListSnapshot },
    subscribe(fn) { sessionListListeners.push(fn); return () => { const i = sessionListListeners.indexOf(fn); if (i >= 0) sessionListListeners.splice(i, 1) } },
  },
  binding(id) {
    if (id !== 's1') return null
    return { sessionId: 's1', eventSource, session: { getSnapshot() { return {} } } }
  },
}
const cleanups = []
const registrations = []
const injections = []
const layoutSelections = []
const fakeReact = {
  createElement() { return null },
  useState(initial) { return [initial, () => {}] },
  useRef(initial) { return { current: initial } },
  useEffect() {},
}
const ctx = {
  layout: {
    selectPanel(id) { layoutSelections.push(id) },
  },
  sessions,
  uiSession: {
    sessionStatus: {
      getSnapshot() { return snapshot },
      subscribe(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1) } },
    },
  },
  effect(fn) {
    const cleanup = fn()
    if (typeof cleanup === 'function') cleanups.push(cleanup)
    return cleanup
  },
  slots: {
    inject(key, callback) { injections.push(key); return callback() },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  },
}
const intervalIds = new Set()
const trackedSetInterval = (fn, ms) => { const id = setInterval(fn, ms); intervalIds.add(id); return id }
const trackedClearInterval = (id) => { intervalIds.delete(id); clearInterval(id) }
async function main() {
new Function('window', 'document', 'MutationObserver', 'fetch', 'crypto', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'console', source)(window, doc, FakeMutationObserver, fakeFetch, crypto, setTimeout, clearTimeout, trackedSetInterval, trackedClearInterval, console)
assert.ok(loader, 'client registered with module loader')
assert.equal(loader.id, 'waitless')
const plugin = loader.factory((name) => {
  assert.equal(name, 'react')
  return fakeReact
})
assert.deepEqual(plugin.inject, ['slots', 'uiSession', 'layout', 'sessions'])
plugin.apply(ctx)
await flush()
assert.deepEqual(injections.slice().sort(), ['conversation.session.header.actions', 'main'].sort())
assert.equal(registrations.length, 2)
const mainReg = registrations.find((entry) => entry.options.name === 'main')
const headerReg = registrations.find((entry) => entry.options.name === 'conversation.session.header.actions')
assert.ok(mainReg, 'main keyed panel is registered')
assert.equal(mainReg.options.key, 'waitless')
assert.ok(headerReg, 'header entry is registered')
assert.equal(headerReg.options.id, 'waitless-cabin')
assert.equal(styles.length, 1)
const headerProps = headerReg.options.inject()
await headerProps.open()
assert.equal(layoutSelections.at(-1), 'waitless', 'header button switches DSH to the embedded waitless page')
assert.equal(calls.filter((call) => call.body && call.body.action).length, 0, 'header click alone does not start the native helper')

const mainProps = mainReg.options.inject()
await mainProps.openCabin()
await flush()
await wait(30)
const radar1 = calls.find((call) => call.url === '/waitless/api/radar')
assert.ok(radar1, 'initial radar push exists')
assert.equal(radar1.body.running, 1)
assert.equal(radar1.body.pending, 0)
assert.equal(radar1.body.unread, 0)
assert.equal(radar1.headers['x-waitless'], '1')
assert.equal(radar1.body.focus.state, 'working')
assert.equal(radar1.body.focus.title, '登录修复')
assert.match(radar1.body.focus.detail, /正在运行命令/)
assert.match(radar1.body.focus.detail, /npm test/)
assert.match(radar1.body.focus.detail, /1\/3/)

eventEntries = eventEntries.concat([
  { type: 'event', event: { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: '测试失败' } } } } },
])
snapshot = new Map([
  ['s1', { running: false, pendingInteraction: undefined, completionUnread: true }],
  ['s2', { running: false, pendingInteraction: undefined, completionUnread: false }],
])
listeners.slice().forEach((fn) => fn())
await wait(340)
const failedRadar = calls.filter((call) => call.url === '/waitless/api/radar').at(-1)
assert.equal(failedRadar.body.running, 0)
assert.equal(failedRadar.body.unread, 1)
assert.equal(failedRadar.body.focus.state, 'failed')
assert.equal(failedRadar.body.focus.title, '登录修复')
assert.match(failedRadar.body.focus.detail, /执行失败/)
assert.match(failedRadar.body.focus.detail, /测试失败/)

snapshot = new Map([
  ['s1', { running: false, pendingInteraction: undefined, completionUnread: false }],
  ['s2', { running: false, pendingInteraction: { kind: 'approval' }, completionUnread: false }],
])
listeners.slice().forEach((fn) => fn())
await wait(340)
const pendingRadar = calls.filter((call) => call.url === '/waitless/api/radar').at(-1)
assert.equal(pendingRadar.body.pending, 1)
assert.equal(pendingRadar.body.focus.id, 's2')
assert.equal(pendingRadar.body.focus.state, 'needs-you')
assert.equal(pendingRadar.body.focus.title, '资料整理')
assert.equal(pendingRadar.body.focus.detail, '需要你确认操作')

assert.equal(doc.title, 'DSH original title', 'title handshake is restored after open')
const firstOpen = calls.filter((call) => call.body && call.body.action === 'open').at(-1)
assert.ok(firstOpen && firstOpen.body.id)
await mainProps.openCabin()
const showCalls = calls.filter((call) => call.body && call.body.action === 'show')
assert.equal(showCalls.length, 1, 'second page mount shows the existing helper')
assert.equal(showCalls[0].body.id, firstOpen.body.id)

await mainProps.layoutPanel([10, 20, 300, 400])
const layoutCall = calls.filter((call) => call.body && call.body.action === 'layout').at(-1)
assert.ok(layoutCall, 'layout bounds are sent')
assert.deepEqual(layoutCall.body.bounds, [10, 20, 300, 400])

panelState.failShowOnce = true
await mainProps.openCabin()
const actions = calls.filter((call) => call.body && call.body.action).map((call) => call.body.action)
assert.ok(actions.at(-2) === 'show' && actions.at(-1) === 'open', '410 from show falls back to a fresh open')
assert.equal(doc.title, 'DSH original title')

const status = await mainProps.pollPanel()
assert.equal(status.returnRequested, false)
assert.equal(status.state, 'attached')
await mainProps.hidePanel()
assert.ok(calls.some((call) => call.body && call.body.action === 'hide'), 'leaving the page hides the helper')
const radarCount = calls.filter((call) => call.url === '/waitless/api/radar').length
listeners.slice().forEach((fn) => fn())
await wait(340)
assert.equal(calls.filter((call) => call.url === '/waitless/api/radar').length, radarCount, 'radar bridge stops when the wait page closes')
mainProps.handleHudReturn()
assert.equal(layoutSelections.at(-1), null, 'HUD return switches DSH back to the current conversation without workspace navigation')
mainProps.leavePanel()
assert.equal(layoutSelections.at(-1), null, 'plain leave also switches DSH back to the conversation')
assert.ok(cleanups.length >= 4)
for (const cleanup of cleanups.reverse()) cleanup()
await flush()
assert.equal(intervalIds.size, 0, 'heartbeat timer cleared on dispose')
console.log('PASS client radar bridge, header action and helper lifecycle')
}
main().catch((error) => { console.error(error); process.exitCode = 1 })