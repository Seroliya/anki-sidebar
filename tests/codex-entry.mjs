// Run from the isolated PowerShell install test. No model turn and no Anki launch.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const cli = process.argv[2]
const home = resolve(process.env.CODEX_HOME || '.')
const lab = dirname(home)
assert.ok(cli && home === join(lab, 'home') && process.env.USERPROFILE === join(lab, 'user')
  && process.env.LOCALAPPDATA === join(lab, 'local') && process.env.APPDATA === join(lab, 'roaming'),
  'Run through tests/install-codex.ps1 in an isolated profile')

const server = 'anki-sidebar'
const child = spawn(cli, ['app-server', '--listen', 'stdio://'], {
  windowsHide: true, cwd: lab, stdio: ['pipe', 'pipe', 'ignore'],
})
const lines = createInterface({ input: child.stdout })
let nextId = 0
const send = (method, params, id) => {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n')
}
async function call(method, params) {
  const id = ++nextId
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(Error('Timeout during ' + method)), 30000)
    function finish(error, result) {
      clearTimeout(timeout)
      lines.off('line', read)
      lines.off('close', closed)
      if (error) reject(error)
      else resolve(result)
    }
    function closed() { finish(Error('Server closed during ' + method)) }
    function read(line) {
      let reply
      try { reply = JSON.parse(line) } catch { return }
      if (reply.id !== id || reply.method) return
      if (reply.error) return finish(Error(method + ' failed with code ' + reply.error.code))
      finish(null, reply.result)
    }
    lines.on('line', read)
    lines.once('close', closed)
    send(method, params, id)
  })
}

async function checkMenu(threadId) {
  const { data } = await call('mcpServerStatus/list', { serverName: server, threadId })
  const row = data.find(item => item.name === server)
  assert.ok(row, threadId ? 'Missing conversation server' : 'Missing global menu server')
  const tool = row.tools.open_anki
  assert.equal(tool.title, '打开 Anki')
  assert.ok(tool._meta['openai/ui'].entrypoints.some(e => e.type === 'thread'))
  const uri = tool._meta.ui.resourceUri
  assert.ok(uri.startsWith('ui://anki-sidebar/') && row.resources.some(r => r.uri === uri))
  return uri
}

try {
  await call('initialize', { clientInfo: { name: 'anki_install_test', version: '1.0' },
    capabilities: { experimentalApi: true } })
  send('initialized', {})
  const uri = await checkMenu()
  const { thread } = await call('thread/start', { ephemeral: true, cwd: lab })
  const context = { threadId: thread.id, server }
  assert.equal(await checkMenu(thread.id), uri)
  const run = (tool, args) => call('mcpServer/tool/call', { ...context, tool, arguments: args })
  let previous
  for (let index = 0; index < 2; index++) {
    const result = await run('open_anki', {})
    assert.equal(result.structuredContent?.state, 'launcher')
    const session = result._meta?.ankiView?.session
    assert.ok(session && session !== previous, 'Expected a fresh panel')
    previous = session
    const { contents: [page] } = await call('mcpServer/resource/read', { ...context, uri })
    assert.equal(page.mimeType, 'text/html;profile=mcp-app')
    assert.ok(page.text.includes('打开 Anki') && page.text.includes('id="resume"'))
    const closed = await run('anki_window', { op: 'end', session })
    assert.equal(closed.structuredContent?.state, 'released')
  }
  console.log('PASS Codex menu discovery, fresh thread, view resource, close and reopen')
} finally {
  child.stdin.end()
  lines.close()
}
