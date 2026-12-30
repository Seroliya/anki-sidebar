import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext, Script } from 'node:vm'
import { setImmediate as flush } from 'node:timers/promises'
import { controller } from '../lib/host.js'
import { createService } from '../codex/mcp.mjs'

const read = name => readFileSync(new URL('../codex/' + name, import.meta.url), 'utf8')
const place = { op: 'place', rect: [0, 0, 676, 645, 676, 685], launch: true }

function setup(t) {
  const calls = []
  const service = createService(() => {
    calls.push('construct')
    return controller({ send(frame) {
      calls.push(frame.op)
      return ({ quit: 'closing', detach: 'detached', cover: 'covered' })[frame.op] || 'ready'
    } })
  })
  t.after(() => service.dispose())
  const request = service.request
  const call = (name, args = {}) => request('tools/call', { name, arguments: args })
  const open = () => call('open_anki')
  const send = async (session, data) => (await call('anki_window', { session, ...data })).structuredContent.state
  return { request, open, send, calls }
}

test('portable plugin advertises one clickable thread menu and a complete offline view', async t => {
  const manifest = JSON.parse(read('plugin.json'))
  const config = JSON.parse(read('mcp.json'))
  assert.equal(manifest.extensions['com.openai'].interface.displayName, 'Anki 侧栏')
  assert.equal(config.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json')
  assert.equal(config.mcpServers['anki-sidebar'].type, 'stdio')
  const { request, open, send, calls } = setup(t)
  const init = await request('initialize', { protocolVersion: '2025-06-18' })
  assert.equal(init.serverInfo.version, manifest.version)
  const { tools } = await request('tools/list')
  assert.equal(tools.length, 2)
  for (const tool of tools) assert.deepEqual(tool._meta.ui.visibility, ['app'])
  const entry = tools.find(t => t._meta['openai/ui'])
  assert.equal(entry.title, '打开 Anki')
  assert.deepEqual(entry._meta['openai/ui'].entrypoints, [{ type: 'thread' }])
  const uri = entry._meta.ui.resourceUri
  assert.equal((await request('resources/list')).resources[0].uri, uri)
  const { contents: [page] } = await request('resources/read', { uri })
  assert.equal(page.mimeType, 'text/html;profile=mcp-app')
  assert.match(page.text, /打开 Anki/)
  assert.doesNotMatch(page.text, /<script[^>]* src=|href="panel.css"|PANEL_PID|APP_VERSION|bridge.json/)
  new Script(page.text.match(/<script type="module">([\s\S]*?)<\/script>/)[1])
  const result = await open()
  const { session } = result._meta.ankiView
  assert.equal(result.structuredContent.state, 'launcher')
  assert.ok(!JSON.stringify(result.content).includes(session))
  assert.equal(await send(session, { op: 'end' }), 'released')
  await assert.rejects(send(session, place))
  await assert.rejects(request('resources/read', { uri: 'file:///fake' }))
  await assert.rejects(request('tools/call', { name: 'open_anki', arguments: { launch: true } }))
  assert.deepEqual(calls, [])
})

test('a session scoped to an open tab cannot inject host commands or steal or close a newer window', async t => {
  const { open, send, calls } = setup(t)
  const a = (await open())._meta.ankiView.session
  const b = (await open())._meta.ankiView.session
  assert.notEqual(a, b)
  for (const invalid of [{ op: 'answer' }, { ...place, pid: 1 }, { ...place, claim: true },
    { ...place, rect: [1, 0, 480, 600, 481, 640] }, { ...place, rect: [0, 0, 421, 500, 500, 540] },
    { ...place, rect: [0, 0, 620, 500, 620, 500] }]) await assert.rejects(send(a, invalid))
  await assert.rejects(send('unregistered', place))
  assert.deepEqual(calls, [])
  assert.equal(await send(a, place), 'ready')
  assert.equal(await send(b, place), 'occupied')
  assert.equal(await send(b, { ...place, take: true }), 'ready')
  assert.equal(await send(a, { op: 'end' }), 'released')
  assert.equal(await send(b, { op: 'quit' }), 'closing')
  assert.equal(await send(b, place), 'ready')
  assert.equal(await send(b, { op: 'detach' }), 'detached')
  assert.equal(await send(b, { op: 'end' }), 'released')
  assert.deepEqual(calls, ['construct', 'place', 'place', 'quit', 'place', 'detach'])
})

test('MCP view initializes with its parent, ignores other frames and shuts down once', async t => {
  const { open, request, calls } = setup(t)
  const result = await open()
  const handlers = {}, requests = []
  const receive = (message, source = parent) => handlers.message({ source, data: { jsonrpc: '2.0', ...message } })
  const parent = {
    postMessage(m) {
      requests.push(m)
      if (m.method === 'ui/initialize') queueMicrotask(() => receive({ id: m.id, result: {} }))
      if (m.method === 'tools/call') {
        void request(m.method, m.params).then(result => receive({ id: m.id, result }))
      }
    },
  }
  const window = { parent, addEventListener: (type, listener) => { handlers[type] = listener } }
  runInNewContext(read('mcp-client.js'), { window, setTimeout, clearTimeout })
  let marker
  const ready = window.ankiView.connect(pid => { marker = pid })
  await flush()
  assert.deepEqual(requests.map(m => m.method), ['ui/initialize', 'ui/notifications/initialized'])
  const notification = { method: 'ui/notifications/tool-result', params: result }
  receive(notification, {})
  assert.equal(marker, undefined)
  receive(notification)
  await ready
  assert.equal(marker, process.pid)
  assert.deepEqual(calls, [])
  assert.equal(await window.ankiView.send(place), 'ready')
  handlers.pagehide({ persisted: true })
  assert.deepEqual(calls, ['construct', 'place'])
  receive({ method: 'ui/resource-teardown', id: 72 })
  handlers.pagehide({ persisted: false })
  await flush()
  assert.equal(requests.at(-1).id, 72)
  assert.deepEqual(calls, ['construct', 'place', 'quit'])
})
