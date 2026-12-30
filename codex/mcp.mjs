// Desktop thread entrypoint. Discovery and opening the launcher never start Anki.
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { desktopController, panelCommand } from './panel.mjs'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
// The installer places the manifest at the plugin root, beside codex/.
const version = JSON.parse(read(existsSync(new URL('plugin.json', import.meta.url))
  ? 'plugin.json' : '../plugin.json')).version
const icon = 'data:image/svg+xml;base64,' + Buffer.from(read('../assets/icon.svg')).toString('base64')
const icons = [{ src: icon, mimeType: 'image/svg+xml' }]
const uri = 'ui://anki-sidebar/panel-' + version + '.html'
const resource = { uri, name: 'Anki', mimeType: 'text/html;profile=mcp-app' }
const serverInfo = { name: 'anki-sidebar', title: 'Anki 侧栏', version, icons }
const capabilities = { tools: {}, resources: {} }
const tools = [
  {
    name: 'open_anki', title: '打开 Anki', icons,
    description: '在当前会话右栏显示 Anki 启动按钮。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: {
      ui: { resourceUri: uri, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type: 'thread' }] },
    },
  },
  {
    name: 'anki_window', title: 'Anki 窗口',
    description: '仅供已打开的 Anki 面板停靠、还原及退出本机窗口。',
    inputSchema: {
      type: 'object', required: ['session', 'op'], additionalProperties: false,
      properties: {
        session: { type: 'string' },
        op: { type: 'string', enum: ['place', 'cover', 'detach', 'quit', 'end'] },
        rect: { type: 'array', minItems: 6, maxItems: 6, items: { type: 'integer', minimum: 0, maximum: 32768 } },
        launch: { type: 'boolean' }, take: { type: 'boolean' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
]

// The sandbox never needs to fetch localhost, arbitrary files or a CDN.
function documentHtml() {
  return read('panel.html').replace('PANEL_PID', '0')
    .replaceAll('href="icon.svg"', 'href="' + icon + '"').replace('src="icon.svg"', 'src="' + icon + '"')
    .replace('<link rel="stylesheet" href="panel.css">', () => '<style>' + read('panel.css') + '</style>')
    .replace('<script type="module" src="client.js"></script>', () =>
      '<script type="module">\n' + read('mcp-client.js').replace('APP_VERSION', version) +
      '\n' + read('client.js') + '\n</script>')
}

function fail(message, code = -32602) {
  throw Object.assign(Error(message), { code })
}

function answer(state) {
  return { content: [{ type: 'text', text: state }], structuredContent: { state } }
}

export function createService(createDock = desktopController) {
  const sessions = new Set()
  let dock

  async function invoke({ name, arguments: args = {} }) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) fail('Invalid arguments')
    if (name === 'open_anki') {
      if (Object.keys(args).length) fail('Expected empty arguments')
      if (sessions.size >= 128) fail('Too many open panels')
      const session = randomUUID()
      sessions.add(session)
      return { ...answer('launcher'), _meta: { ankiView: { session, pid: process.pid } } }
    }
    if (name !== 'anki_window' || !sessions.has(args.session)) fail('Unknown view')
    if (!tools[1].inputSchema.properties.op.enum.includes(args.op)
        || Object.keys(args).some(key => !Object.hasOwn(tools[1].inputSchema.properties, key))) fail('Invalid operation')
    const { session, op, rect, launch, take } = args
    const command = panelCommand({ op: op === 'end' ? 'quit' : op, rect, launch, take,
      claim: take === true && launch === true }, session)
    if (!command || (take && !launch)) fail('Invalid window command')
    if (op === 'end') sessions.delete(session)
    if (!dock && (op !== 'place' || !command.launch)) return answer('released')
    try {
      dock ??= createDock()
      return answer(await dock.request(command))
    } catch {
      return answer('unavailable')
    }
  }

  return {
    async request(method, params = {}) {
      switch (method) {
        case 'initialize': {
          const supported = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
          const protocolVersion = supported.includes(params.protocolVersion) ? params.protocolVersion : supported[0]
          return { protocolVersion, capabilities, serverInfo }
        }
        case 'ping': return {}
        case 'tools/list': return { tools }
        case 'tools/call': return invoke(params)
        case 'resources/list': return { resources: [resource] }
        case 'resources/templates/list': return { resourceTemplates: [] }
        case 'resources/read':
          if (params.uri !== uri) fail('Resource not found', -32002)
          return { contents: [{ uri, mimeType: resource.mimeType, text: documentHtml(),
            _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } } } }] }
        default: fail('Method not found', -32601)
      }
    },
    async dispose() {
      sessions.clear()
      await dock?.dispose()
    },
  }
}

async function serve() {
  // Avoid keeping a Windows handle to the plugin cache across updates.
  process.chdir(homedir())
  const service = createService()
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  const write = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  try {
    for await (const line of lines) {
      let message
      try { message = JSON.parse(line) } catch {
        write({ id: null, error: { code: -32700, message: 'Parse error' } })
        continue
      }
      if (message?.id === undefined) continue
      const { id, method, params } = message
      try {
        if (message.jsonrpc !== '2.0' || typeof method !== 'string') fail('Invalid request', -32600)
        write({ id, result: await service.request(method, params) })
      } catch (err) {
        const error = Number.isInteger(err.code) ? { code: err.code, message: err.message }
          : { code: -32603, message: 'Panel unavailable' }
        write({ id, error })
      }
    }
  } finally { await service.dispose() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await serve()
