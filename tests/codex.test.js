import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes, createHmac } from 'node:crypto'
import { request } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { makePanel, signed } from '../codex/panel.mjs'
import { controller } from '../lib/host.js'

const place = { op: 'place', rect: [0, 0, 1268, 1210, 1268, 1285], launch: true }
const here = { 'sec-fetch-site': 'same-origin' }

async function setup(t) {
  const calls = []
  const dock = controller({ parent: 73, pid: 22, send(frame) {
    calls.push(frame)
    if (frame.op === 'detach') return 'detached'
    if (frame.op === 'quit') return 'closing'
    return 'ready'
  } })
  const panel = makePanel(dock, { grace: 70, linger: 1000 })
  const url = await panel.open()
  t.after(() => panel.stop())
  const { origin } = new URL(url)
  function connect(id = randomUUID()) {
    return new Promise((resolve, reject) => {
      const req = request(url + 'live/' + id, { headers: here }, res => {
        res.once('data', chunk => {
          if (!String(chunk).includes('connected')) return reject(Error('SSE rejected'))
          resolve({ id, close: () => res.destroy() })
        })
      })
      req.on('error', reject)
      req.end()
    })
  }
  const post = async (view, data, extra = {}) => fetch(url + 'window', {
    method: 'POST',
    headers: { ...here, 'Content-Type': 'application/json', Origin: origin, 'X-Anki-View': view.id, ...extra },
    body: typeof data === 'string' ? data : JSON.stringify(data),
  })
  return { url, calls, connect, post }
}

test('a v2 envelope signs exactly the frame bytes, without the installed key', () => {
  const key = randomBytes(32)
  const frame = { v: 1, parent: 73, pid: 22, ...place }
  const env = signed(frame, key)
  assert.equal(env.v, 2)
  assert.deepEqual(JSON.parse(env.frame), frame)
  assert.equal(env.mac, createHmac('sha256', key).update(JSON.stringify(frame)).digest('hex'))
  assert.ok(!JSON.stringify(env).includes(key.toString('hex')))
})

test('the panel serves only bundled files from a random loopback path', async t => {
  const { url } = await setup(t)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/anki\/[a-zA-Z0-9_-]{32}\/$/)
  const html = await fetch(url)
  assert.equal(html.status, 200)
  assert.match(html.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(html.headers.get('cache-control'), /no-store/)
  assert.match(await html.text(), /<title>Anki<\/title>/)
  for (const file of ['client.js', 'panel.css', 'icon.svg']) assert.ok((await fetch(url + file)).ok)
  for (const file of ['bridge.json', 'panel.mjs', '../', 'window', 'live/abc']) {
    assert.ok(!(await fetch(url + file)).ok)
  }
  assert.equal((await fetch(url, { headers: { Origin: 'http://other.invalid' } })).status, 403)
  const status = await new Promise((resolve, reject) => {
    const req = request(url, { headers: { host: 'other.invalid' } }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(status, 403)
})

test('wrong origin, inactive views, invalid data and forged host fields cannot control Anki', async t => {
  const { calls, connect, post } = await setup(t)
  const view = await connect()
  for (const headers of [{ origin: 'https://other.invalid' }, { 'sec-fetch-site': 'cross-site' },
    { 'content-type': 'text/plain' }, { 'x-anki-view': 'inactive' }]) {
    assert.equal((await post(view, place, headers)).status, 403)
  }
  for (const msg of ['{', { op: 'answer' }, { ...place, rect: [0, 0, 640, 320, 800, 360] },
    { ...place, rect: [0, 0, 640, 300, 640, 300] }]) {
    assert.equal((await post(view, msg)).status, 400)
  }
  assert.equal((await post(view, 'x'.repeat(1025))).status, 413)
  assert.equal(calls.length, 0)
  const res = await post(view, { ...place, id: 'bad', parent: 1, pid: 2, token: 'bad', sql: 'ignored' })
  assert.deepEqual(await res.json(), { state: 'ready' })
  assert.deepEqual(calls, [{ v: 1, parent: 73, pid: 22, op: 'place', rect: place.rect }])
})

test('an SSE reconnect or refresh keeps the same window, closing its last page quits once', async t => {
  const { calls, connect, post } = await setup(t)
  const first = await connect()
  await post(first, place)
  const second = await connect()
  assert.equal((await post(first, { op: 'quit' })).status, 403)
  await post(second, { ...place, take: true })
  assert.equal(calls.at(-1).take, true)
  second.close()
  const third = await connect()
  await delay(120)
  assert.deepEqual(calls.map(f => f.op), ['place', 'place'])
  third.close()
  await delay(160)
  assert.deepEqual(calls.map(f => f.op), ['place', 'place', 'quit'])
})

test('closing a detached panel leaves the independent Anki window running', async t => {
  const { calls, connect, post } = await setup(t)
  const view = await connect()
  await post(view, place)
  assert.deepEqual(await (await post(view, { op: 'detach' })).json(), { state: 'detached' })
  view.close()
  await delay(160)
  assert.deepEqual(calls.map(f => f.op), ['place', 'detach'])
})

test('losing a handoff clears local quit rights, even if the old tab closes later', async () => {
  let state = 'ready'
  const calls = []
  const c = controller({ send: frame => { calls.push(frame.op); return state } })
  const id = randomUUID()
  assert.equal(await c.request({ ...place, id }), 'ready')
  state = 'occupied'
  assert.equal(await c.request({ ...place, id }), 'occupied')
  assert.equal(await c.request({ op: 'quit', id }), 'released')
  await c.dispose()
  assert.deepEqual(calls, ['place', 'place'])
})

test('a hidden tab that lost Anki can no longer issue quit or block another panel', async () => {
  for (const reply of ['released', 'absent', 'occupied', 'denied']) {
    const calls = []
    const c = controller({ send: frame => {
      calls.push(frame.op)
      return frame.op === 'cover' ? reply : 'ready'
    } })
    const id = randomUUID()
    await c.request({ ...place, id })
    await c.request({ op: 'cover', id })
    assert.equal(await c.request({ op: 'quit', id }), 'released')
    assert.equal(await c.request({ ...place, id: randomUUID() }), 'ready')
    assert.deepEqual(calls, ['place', 'cover', 'place'])
    await c.dispose()
  }
})
