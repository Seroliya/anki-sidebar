// MCP Apps view transport. The actual review and editing UI stays in Anki.
window.ankiView = (() => {
  let seq = 0, session, done = false
  const pending = new Map()
  const post = message => window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*')
  function request(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++seq
      const timeout = setTimeout(() => {
        pending.delete(id)
        reject(Error('MCP timeout'))
      }, 9000)
      pending.set(id, reply => {
        clearTimeout(timeout)
        if (reply.error || reply.result?.isError) reject(Error('MCP error'))
        else resolve(reply.result)
      })
      post({ id, method, params })
    })
  }
  async function send(command) {
    if (!session || (done && command.op !== 'end')) throw Error('View closed')
    const result = await request('tools/call', { name: 'anki_window', arguments: { session, ...command } })
    const state = result?.structuredContent?.state || result?.content?.[0]?.text
    if (!state) throw Error('No response')
    return state
  }
  async function end() {
    if (!session || done) return
    done = true
    await send({ op: 'end' }).catch(() => {})
  }
  async function connect(paint) {
    let accept
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('No Anki view')), 12000)
      accept = data => {
        if (session || !data || typeof data.session !== 'string' || !Number.isSafeInteger(data.pid)) return
        session = data.session
        paint(data.pid)
        clearTimeout(timer)
        resolve()
      }
    })
    window.addEventListener('message', event => {
      const m = event.data
      if (event.source !== window.parent || m?.jsonrpc !== '2.0') return
      if (!m.method) {
        pending.get(m.id)?.(m)
        pending.delete(m.id)
      } else if (m.method === 'ui/notifications/tool-result') {
        accept(m.params?._meta?.ankiView)
      } else if (m.method === 'ui/resource-teardown') {
        void end().finally(() => post({ id: m.id, result: {} }))
      } else if (m.method === 'ping') post({ id: m.id, result: {} })
    })
    window.addEventListener('pagehide', event => { if (!event.persisted) void end() })
    const init = request('ui/initialize', {
      protocolVersion: '2026-01-26',
      appInfo: { name: 'anki-sidebar', version: 'APP_VERSION' }, appCapabilities: {},
    }).then(() => {
      post({ method: 'ui/notifications/initialized', params: {} })
      accept(window.openai?.toolResponseMetadata?.ankiView)
    })
    await Promise.all([ready, init])
  }
  return { send, connect }
})()
