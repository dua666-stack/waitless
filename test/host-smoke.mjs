import assert from 'node:assert/strict'
import http from 'node:http'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNativePanels } from '../native-panel.js'
import { apply, radarLine } from '../index.js'

const testLog = join(mkdtempSync(join(tmpdir(), 'waitless-log-')), 'plugin.log')
process.env.DSH_WAITLESS_LOG_FILE = testLog
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 0. Host-to-helper focus line encoding; text must remain one space-separated line.
{
  const title = '登录 修复'
  const detail = '运行命令 npm test & "检查"'
  const line = radarLine({
    running: 1, pending: 0, unread: 0, startedAt: Date.now(),
    focus: { state: 'working', title, detail },
  })
  const tokens = line.split(' ')
  assert.ok(tokens.includes('focus_state=working'))
  assert.ok(tokens.includes('focus_title=' + encodeURIComponent(title)))
  assert.ok(tokens.includes('focus_detail=' + encodeURIComponent(detail)))
  assert.equal(line.includes('\n'), false)
  const invalid = radarLine({ running: 0, focus: { state: 'nope', title: 'x' } })
  assert.ok(invalid.split(' ').includes('focus_state='))
  const loneSurrogate = String.fromCharCode(0xd800)
  const malformed = radarLine({ running: 0, focus: { state: 'working', title: '坏' + loneSurrogate + '标题', detail: '好的' } })
  assert.ok(malformed.split(' ').some((token) => token.startsWith('focus_title=')))
  assert.ok(!malformed.includes('undefined'))
  console.log('PASS radar focus encoding')
}

// 1. Native manager protocol against an in-process fake helper.
{
  const lines = []
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  child.exitCode = null
  child.killed = false
  child.stdin.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      if (!line) continue
      lines.push(line)
      if (line === 'close') {
        child.exitCode = 0
        setImmediate(() => child.emit('close', 0, null))
      }
      if (line === 'show') child.stdout.write('visibility shown\n')
      if (line === 'hide') child.stdout.write('visibility hidden\n')
    }
  })
  child.kill = () => {
    if (child.exitCode === null) {
      child.exitCode = 1
      child.emit('close', 1, 'SIGTERM')
    }
  }
  setImmediate(() => {
    child.stdout.write('attached\n')
    child.stdout.write('ready\n')
  })

  const manager = createNativePanels({ platform: 'win32', attachTimeoutMs: 3000, launchView: () => child })
  const id = '11111111-1111-4111-8111-111111111111'
  const opened = await manager.open(id)
  assert.equal(opened.id, id)
  assert.ok(opened.state === 'attached' || opened.state === 'ready', 'open should resolve after attach: ' + JSON.stringify(opened))
  manager.setRadar('radar running=1 pending=0 unread=0 started=1000 at=2000')
  manager.show(id)
  manager.layout(id, [10, 20, 300, 400])
  child.stdout.write('return\n')
  await wait(40)
  assert.equal(manager.status(id).returnRequested, true, 'return line sets the HUD return request')
  manager.show(id)
  assert.equal(manager.status(id).returnRequested, false, 'showing again clears the previous return request')
  manager.hide(id)
  await wait(120)
  assert.ok(lines.includes('radar running=1 pending=0 unread=0 started=1000 at=2000'), 'radar line is forwarded')
  assert.ok(lines.includes('show'), 'show line is forwarded')
  assert.ok(lines.includes('10 20 300 400'), 'layout bounds are forwarded')
  assert.ok(lines.includes('hide'), 'hide line is forwarded')
  manager.dispose()
  await wait(80)
  assert.ok(lines.includes('close'), 'close line is forwarded')
  const logText = readFileSync(testLog, 'utf8')
  assert.match(logText, /spawn id=11111111-1111-4111-8111-111111111111/)
  assert.match(logText, /helper\[11111111-1111-4111-8111-111111111111\] ready/)
  console.log('PASS native panel protocol (fake child)')
}

// 2. Host route guard, health endpoint, and radar validation without starting the native helper.
{
  let handler = null
  const cleanups = []
  const ctx = {
    webServer: {
      register(route) {
        assert.equal(route.kind, 'prefix')
        assert.equal(route.path, '/waitless')
        handler = route.handler
        return () => { handler = null }
      },
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
      return dispose
    },
    get() { return undefined },
  }
  apply(ctx)
  assert.equal(typeof handler, 'function')
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const base = 'http://127.0.0.1:' + port + '/waitless/api'
  try {
    const health = await fetch(base + '/health')
    assert.equal(health.status, 200)
    assert.equal((await health.json()).ok, true)

    const noHeader = await fetch(base + '/radar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    assert.equal(noHeader.status, 403)

    const badJson = await fetch(base + '/radar', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-waitless': '1' },
      body: '{bad',
    })
    assert.equal(badJson.status, 400)

    const radar = await fetch(base + '/radar', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-waitless': '1' },
      body: JSON.stringify({ running: 1, pending: 0, unread: 0, startedAt: Date.now() }),
    })
    assert.equal(radar.status, 200)
    assert.equal((await radar.json()).ok, true)

    const badId = await fetch(base + '/panel', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-waitless': '1' },
      body: JSON.stringify({ action: 'open', id: 'not-a-uuid' }),
    })
    assert.equal(badId.status, 400)

    const foreignHost = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/waitless/api/health', headers: { host: 'evil.example' } }, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      })
      req.on('error', reject)
      req.end()
    })
    assert.equal(foreignHost, 403)
    console.log('PASS host route guard and radar bridge')
  } finally {
    await new Promise((resolve) => server.close(resolve))
    for (const dispose of cleanups.reverse()) {
      try { dispose() } catch {}
    }
  }
}

console.log('ALL PASS')
