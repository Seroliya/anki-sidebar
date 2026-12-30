import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { randomUUID } from 'node:crypto'
import { setImmediate as flush } from 'node:timers/promises'

const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

// Execute the real client entry with a tiny mock of the DSH React and slot APIs.
function shell({ conflict = false } = {}) {
  const calls = [], states = [], disposers = [], events = new Map(), opens = []
  const model = { calls, states, events, opens, time: 0, expanded: false,
    target: { sessionId: 'one' }, reply: 'ready', blocked: false, modal: false, visible: true }
  const input = {
    addEventListener(k, v) { events.set(k, v) },
    removeEventListener(k, v) { if (events.get(k) === v) events.delete(k) },
  }
  const element = {
    isConnected: true, contains: child => child === element,
    getBoundingClientRect: () => ({ left: 520, top: 65, right: 520 + model.width,
      bottom: 750, width: model.width, height: 685 }),
  }
  model.width = 480
  const document = { ...input, hidden: false, querySelector: () => model.modal,
    elementFromPoint: () => model.blocked ? {} : element }
  let hooks = [], index
  const react = {
    useState: initial => [states.at(-1) || initial, status => states.push(status)],
    useRef: current => (hooks[index++] ??= { current }),
    useLayoutEffect: effect => { model.effect = effect },
    createElement: (type, props, ...children) => {
      if (props?.ref) props.ref.current = element
      return { type, props, children }
    },
  }
  const env = {
    window: { ...input, __ModuleLoader__: { load: entry => { model.entry = entry } } },
    document, crypto: { randomUUID }, performance: { now: () => model.time },
    AbortSignal, innerWidth: 1000, innerHeight: 800,
    ResizeObserver: class {
      constructor(wake) { model.wake = wake }
      observe(node) { assert.equal(node, element) }
      disconnect() { model.observerStopped = true }
    },
    setInterval(fn) { model.tick = fn; return 27 },
    clearInterval(id) { assert.equal(id, 27); model.timerStopped = true },
    setTimeout(fn, delay) { model.soon = fn; model.delay = delay; return 28 },
    clearTimeout(id) { if (id === 28) model.soon = null },
    fetch: async (url, options) => {
      assert.equal(url, 'api/dsh-anki/panel')
      assert.equal(options.method, 'POST')
      calls.push(JSON.parse(options.body))
      return { ok: true, json: async () => ({ state: model.reply }) }
    },
  }
  runInNewContext(src, env)
  assert.equal(model.entry.id, 'dsh-anki-sidebar')
  const extension = model.entry.factory(name => { assert.equal(name, 'react'); return react })
  const context = {
    effect: fn => disposers.push(fn()),
    inject: (deps, fn) => fn(context),
    sidebarRightTabs: { register: tab => { model.tab = tab; return () => {} } },
    sidebarRight: {
      registerCloseHandler(kind, close) {
        assert.equal(kind, 'anki')
        model.close = (session = 'one', id = 't1') => close(session, { id, kind })
        return () => { model.close = null }
      },
      commandTarget: () => model.target,
      openTabFromTarget: (kind, captured) => opens.push([kind, captured]),
      isExpanded: () => model.expanded,
      toggleExpanded: () => { model.expanded = !model.expanded },
    },
    slots: {
      inject: (slot, fn) => fn(),
      register: (slot, body) => {
        assert.equal(slot.name, 'sidebar.right.pane.tab')
        model.body = body
        return () => {}
      },
    },
    shortcuts: {
      runtime: 'desktop', platform: 'windows',
      register(cmd) {
        if (conflict && cmd.defaults['desktop:windows']) throw Error('already in use')
        model.command = cmd
        return () => {}
      },
      catalog: { getSnapshot: () => [{ id: 'anki.open', conflicts: [], modified: model.modified,
        binding: conflict ? null : { code: 'KeyK', modifiers: ['control','alt'] } }] },
    },
  }
  extension.apply(context)
  model.mount = () => {
    const abort = new AbortController()
    const tab = { id: 't1', signal: abort.signal, visible: model.visible }
    hooks = []
    model.render = () => {
      index = 0
      return model.body({ sessionId: 'one', useTabInfo: () => ({ tab }) })
    }
    model.render()
    model.abort = () => abort.abort()
    model.unmount = model.effect()
  }
  model.dispose = () => { model.unmount?.(); for (const off of disposers.reverse()) off?.() }
  return model
}

test('registration opens the right tab only in a session and outside modals', () => {
  const c = shell()
  assert.equal(c.tab.kind, 'anki')
  assert.equal(c.tab.guide[0].commandId, c.command.id)
  assert.equal(c.command.defaults['desktop:windows'].code, 'KeyK')
  assert.equal(c.command.resolve({ modal: 'settings' }).status, 'pass')
  const run = c.command.resolve({ target: null }).run
  c.target = undefined
  assert.equal(c.command.resolve({ target: null }).status, 'blocked')
  run()
  assert.deepEqual(c.opens, [['anki', { sessionId: 'one' }]])
  assert.equal(c.expanded, true)
  c.dispose()
  assert.equal(c.events.size, 0)
  assert.equal(c.close, null)
})

test('the keyboard fallback respects conflicts, remapping, IMEs and untrusted events', () => {
  const e = { ctrlKey: true, altKey: true, key: 'k', isTrusted: true, preventDefault() {},
    getModifierState: () => false }
  const other = shell({ conflict: true })
  assert.equal(other.command.defaults['desktop:windows'], undefined)
  other.events.get('keydown')(e)
  assert.equal(other.opens.length, 0)
  other.dispose()
  const c = shell()
  const press = c.events.get('keydown')
  for (const extra of [{ key: '3' }, { defaultPrevented: true }, { isComposing: true },
    { isTrusted: false }, { repeat: true }, { getModifierState: () => true }]) press({ ...e, ...extra })
  c.modal = true
  press(e)
  c.modal = false
  c.modified = true
  press(e)
  assert.equal(c.opens.length, 0)
  c.modified = false
  press(e)
  assert.equal(c.opens.length, 1)
  c.dispose()
})

test('one launch per visible tab, movement, occlusion, resizing and plugin unload', async () => {
  const c = shell()
  c.visible = false
  c.mount()
  assert.deepEqual(c.calls, [])
  c.visible = true
  c.blocked = true
  c.mount()
  assert.deepEqual(c.calls, [])
  c.blocked = false
  await c.tick()
  assert.deepEqual(c.calls[0].rect, [520,65,480,685,1000,800])
  assert.equal(c.calls[0].launch, true)
  await c.tick()
  assert.equal(c.calls.length, 1)
  c.blocked = true
  await c.tick()
  c.blocked = false
  c.width = 220
  await c.tick()
  assert.equal(c.states.at(-1), 'small')
  c.width = 410
  await c.tick()
  assert.equal(c.calls.at(-1).launch, false)
  assert.equal(c.states.at(-1), 'ready')
  c.abort()
  c.dispose()
  await flush()
  assert.deepEqual(c.calls.map(f => f.op), ['place','cover','cover','place','release'])
  assert.equal(new Set(c.calls.map(f => f.id)).size, 1)
  assert.ok(c.timerStopped && c.observerStopped)
  assert.equal(c.events.size, 0)
})

test('only the matching explicit close quits, once, even during initial placement', async () => {
  const c = shell()
  c.mount()
  c.close('two')
  c.close('one', 't2')
  assert.equal(c.calls.length, 1)
  c.close()
  c.close()
  c.abort()
  c.dispose()
  await flush()
  assert.deepEqual(c.calls.map(f => f.op), ['place', 'quit'])
  assert.equal(c.calls[0].id, c.calls[1].id)
})

test('collapse only releases, subsequent close of that parked tab quits', async () => {
  const c = shell()
  c.mount()
  await flush()
  c.unmount()
  assert.deepEqual(c.calls.map(f => f.op), ['place', 'release'])
  c.visible = false
  c.mount()
  c.close()
  c.dispose()
  assert.deepEqual(c.calls.map(f => f.op), ['place', 'release', 'quit'])
})

test('a standalone window survives tab close, as does any unclaimed Anki', async () => {
  for (const reply of ['ready', 'occupied', 'offline', 'unsupported', 'denied', 'missing']) {
    const c = shell()
    c.reply = reply
    c.mount()
    await flush()
    if (reply === 'ready') {
      const pop = c.render().children[1].children[1]
      assert.equal(pop.children[0], '独立窗口')
      pop.props.onClick()
      assert.equal(c.calls.at(-1).op, 'detach')
    }
    c.close()
    c.abort()
    c.dispose()
    assert.ok(!c.calls.some(f => f.op === 'quit'))
  }
})

test('poll quickly during launch, show native sync, slow down after ready', async () => {
  const c = shell()
  c.reply = 'starting'
  c.mount()
  await flush()
  assert.ok(c.delay < 100)
  c.time = c.delay
  c.reply = 'syncing'
  await c.soon()
  assert.equal(c.soon, null)
  const ui = c.render()
  assert.equal(ui.children[0].children[0], null)
  assert.match(ui.children[1].children[0].children[0], /正在同步/)
  c.time += 280
  c.reply = 'ready'
  await c.tick()
  assert.equal(c.states.at(-1), 'ready')
  c.time += 1000
  await c.tick()
  assert.deepEqual(c.calls.map(f => f.launch), [true, false, false])
  c.dispose()
})

test('close while launching cancels pending retries and never launches again', async () => {
  const c = shell()
  c.reply = 'starting'
  c.mount()
  await flush()
  const wake = c.soon
  c.close()
  c.abort()
  c.dispose()
  assert.equal(c.soon, null)
  c.time = 1000
  await wake()
  assert.deepEqual(c.calls.map(f => f.op), ['place', 'quit'])
})

test('a deliberate Anki shutdown does not reopen it on the next heartbeat', async () => {
  const c = shell()
  c.mount()
  await flush()
  c.time += 2000
  c.reply = 'offline'
  await c.tick()
  assert.equal(c.states.at(-1), 'disconnected')
  c.time += 100000
  await c.tick()
  assert.equal(c.calls.length, 2)
  assert.equal(c.calls[1].launch, false)
  c.dispose()
})
