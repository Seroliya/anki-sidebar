import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { apply, controller, exchange } from '../lib/host.js'
import { LEASE_MS, PATH, parseCommand, readCommand } from '../lib/protocol.js'

const id = 'panel-100001'
const rect = [610, 80, 390, 600, 1000, 743]
const place = { id, op: 'place', rect }
const post = (body, type = 'application/json') => new Request('http://local.invalid' + PATH, {
  method: 'POST', headers: { 'Content-Type': type }, body,
})

test('only bounded geometry and explicit boolean flags reach the controller', () => {
  assert.deepEqual(parseCommand({ ...place, launch: 'true', claim: 1, pid: 200, sql: 'ignored' }),
    { ...place, launch: false, claim: false })
  for (const input of [null, {}, { ...place, op: 'answer' }, { ...place, id: '../path' },
    { ...place, id: 'a'.repeat(65) }, { ...place, id: 'bad token123' }, { ...place, id: [id] },
    ...[[1,2,3], [0,0,230,179,300,300], [0,0,229,180,300,300], [611,80,390,600,1000,743],
      [3.5,0,230,180,600,500], [null,0,230,180,600,500], [-1,0,230,180,600,500],
      [0,0,230,180,32769,500], [0,400,230,180,300,500]].map(rect => ({ ...place, rect }))]) {
    assert.equal(parseCommand(input), null)
  }
  for (const op of ['release','cover','detach','quit']) {
    assert.deepEqual(parseCommand({ ...place, op, launch: true, token: randomUUID(), pid: 1 }), { id, op })
  }
})

test('the HTTP endpoint rejects malformed bodies and form posts', async () => {
  const raw = JSON.stringify(place)
  assert.equal((await readCommand(post(raw, 'application/json; charset=utf-8'))).id, id)
  assert.equal(await readCommand(new Request('http://local.invalid' + PATH)), null)
  assert.equal(await readCommand(post(raw, 'text/plain')), null)
  assert.equal(await readCommand(post('{')), null)
  assert.equal(await readCommand(post(' '.repeat(1025) + raw)), null)
  const oversize = post(raw)
  oversize.headers.set('content-length', '1100')
  assert.equal(await readCommand(oversize), null)
})

test('a background refresh never starts a new Anki process', async () => {
  let launches = 0
  let now = 0
  let response = 'absent'
  const c = controller({ send: async () => response, clock: () => now, start: () => ++launches })
  assert.equal(await c.request(place), 'offline')
  assert.equal(launches, 0)
  assert.deepEqual(await Promise.all([1,2,3].map(() => c.request({ ...place, launch: true }))),
    ['starting','starting','starting'])
  assert.equal(launches, 1)
  now = 35000
  assert.equal(await c.request(place), 'offline')
  response = 'busy'
  assert.equal(await c.request({ ...place, launch: true }), 'busy')
  response = 'denied'
  assert.equal(await c.request({ ...place, launch: true }), 'denied')
  assert.equal(launches, 1)
  const missing = controller({ send: () => 'absent', start: () => false })
  assert.equal(await missing.request({ ...place, launch: true }), 'missing')
})

test('only the most recent tab can hide, detach, or release the panel', async () => {
  let now = 1
  const sent = []
  const c = controller({ parent: 31, pid: 53, clock: () => now,
    send: frame => { sent.push(frame); return frame.op === 'place' ? 'ready' : frame.op } })
  const next = { ...place, id: 'panel-100002' }
  assert.equal(await c.request(place), 'ready')
  assert.deepEqual(sent[0], { v: 1, op: 'place', parent: 31, pid: 53, rect })
  assert.equal(await c.request(next), 'occupied')
  await c.request({ ...next, claim: true })
  for (const op of ['release','cover','detach','quit']) assert.equal(await c.request({ id, op }), 'released')
  assert.equal(sent.length, 2)
  now += LEASE_MS - 1
  await c.request({ id: next.id, op: 'cover' })
  now += 2
  assert.equal(await c.request(place), 'occupied')
  now += LEASE_MS
  assert.equal(await c.request(place), 'ready')
  await c.request({ id, op: 'detach' })
  await c.dispose()
  assert.deepEqual(sent.map(f => f.op), ['place', 'place', 'cover', 'place', 'detach'])
  assert.equal(await c.request(place), 'closed')
})

test('quit requires the same active or parked owner and never follows detach or disposal', async () => {
  const sent = []
  const c = controller({ parent: 123, pid: 456, send(message) {
    sent.push(message)
    return message.op === 'place' ? 'syncing' : 'closing'
  } })
  const quit = { op: 'quit', id }
  assert.equal(await c.request(quit), 'released')
  await c.request(place)
  assert.equal(await c.request(quit), 'closing')
  assert.deepEqual(sent.at(-1), { v: 1, op: 'quit', parent: 123, pid: 456 })
  assert.equal(await c.request(quit), 'released')
  await c.request(place)
  await c.request({ id, op: 'release' })
  assert.equal(await c.request(quit), 'closing')
  await c.request(place)
  await c.request({ id, op: 'detach' })
  assert.equal(await c.request(quit), 'released')
  await c.request(place)
  await c.dispose()
  assert.deepEqual(sent.map(f => f.op), ['place','quit','place','release','quit','place','detach','place','release'])
})

test('a cold close uses only its own startup token, and retries until the pipe opens', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = []
  let token
  const c = controller({ start(value) { token = value; return true },
    send(frame) { sent.push(frame); return sent.length < 3 ? 'absent' : 'closing' } })
  assert.equal(await c.request({ ...place, launch: true }), 'starting')
  assert.match(token, /^[a-f0-9-]{36}$/)
  assert.equal(await c.request({ op: 'quit', id, token: 'injected' }), 'closing')
  t.mock.timers.tick(410)
  await flush()
  t.mock.timers.tick(900)
  await flush()
  assert.deepEqual(sent.map(f => f.op), ['place', 'quit', 'quit'])
  assert.equal(sent[1].token, token)
  assert.deepEqual(sent[1], sent[2])
  await c.dispose()
})

test('reopen, expiry, and host cleanup cancel any outstanding cold close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const mode of ['reopen', 'expire', 'dispose']) {
    const sent = []
    let time = 0
    const c = controller({ start: () => true, clock: () => time,
      send(frame) { sent.push(frame.op); return 'absent' } })
    await c.request({ ...place, launch: true })
    await c.request({ op: 'quit', id })
    if (mode === 'reopen') await c.request({ ...place, id: 'panel-100004', launch: true })
    if (mode === 'expire') time = 40000
    if (mode === 'dispose') await c.dispose()
    t.mock.timers.tick(500)
    await flush()
    assert.equal(sent.filter(op => op === 'quit').length, 1)
    await c.dispose()
  }
})

test('in-flight moves finish before later release, disposal and cleanup are idempotent', async () => {
  const sent = []
  let finish
  const c = controller({ send: frame => {
    sent.push(frame.op)
    if (sent.length === 1) return new Promise(resolve => { finish = resolve })
    return 'ready'
  } })
  const opening = c.request(place)
  await Promise.resolve()
  const close = c.request({ id, op: 'release' })
  assert.deepEqual(sent, ['place'])
  finish('ready')
  await Promise.all([opening, close])
  await c.request(place)
  await Promise.all([c.dispose(), c.dispose()])
  assert.deepEqual(sent, ['place','release','place','release'])
})

test('fragmented replies, invalid messages, disconnects and timeouts use a disposable pipe', async t => {
  const address = process.platform === 'win32'
    ? '\\\\.\\pipe\\dsh-anki-test-' + randomUUID() : '/tmp/dsh-anki-' + randomUUID()
  const seen = []
  const server = createServer(socket => {
    socket.on('error', () => {})
    socket.once('data', data => {
      assert.equal(data.at(-1), 10)
      const frame = JSON.parse(data.toString())
      seen.push(frame.op)
      if (frame.op === 'split') {
        socket.write('re')
        setImmediate(() => socket.end('ady\n'))
      } else if (frame.op === 'bad') socket.end('foreign-response\n')
      else if (frame.op === 'long') socket.end('x'.repeat(140))
      else if (frame.op === 'gone') socket.end()
    })
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(address, resolve))
  t.after(() => server.close())
  assert.equal(await exchange({ op: 'split' }, address), 'ready')
  for (const op of ['bad','long','gone']) assert.equal(await exchange({ op }, address), 'unavailable')
  assert.equal(await exchange({ op: 'slow' }, address, 150), 'busy')
  assert.deepEqual(seen, ['split','bad','long','gone','slow'])
})

test('a bare Node or browser-only host cannot dock the desktop', async () => {
  let api, cleanup
  apply({ get: () => ({ name: 'desktop' }), effect: fn => { cleanup = fn() },
    connection: { fetch: { register: route => { api = route } } } })
  assert.equal(api.path, PATH)
  assert.deepEqual(api.methods, ['POST'])
  const response = await api.fetch(post(JSON.stringify({ ...place, launch: true })))
  assert.equal((await response.json()).state, 'unsupported')
  await cleanup()
})
