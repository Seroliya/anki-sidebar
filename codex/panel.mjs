// The browser fallback starts one loopback service per panel, on demand.
import { execFileSync, spawn } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { childEnvironment, controller, exchange } from '../lib/host.js'
import { ID, parseCommand } from '../lib/protocol.js'

const file = fileURLToPath(import.meta.url)
const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')

export function signed(frame, key) {
  const body = JSON.stringify(frame)
  return { v: 2, frame: body, mac: createHmac('sha256', key).update(body).digest('hex') }
}

function desktop() {
  if (process.platform !== 'win32') throw Error('需要 Windows 版 Codex。')
  const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  // The desktop may be in the tray when the request is queued. Prefer the
  // visible process, then its oldest signed-package process. Qt still checks
  // the image and the actual window's two markers before placing anything.
  const query = String.raw`Get-Process -Name ChatGPT,Codex -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -match '\\WindowsApps\\OpenAI\.Codex_[^\\]+__2p2nqsd0c76g0\\app\\(ChatGPT|Codex)\.exe$' } |
    Sort-Object @{Expression={$_.MainWindowHandle -eq 0}},StartTime |
    Select-Object -First 1 -ExpandProperty Id`
  const pid = Number(execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', query],
    { windowsHide: true, encoding: 'utf8', timeout: 8000 }).trim())
  if (!Number.isSafeInteger(pid) || pid < 1) throw Error('未找到本机 Codex 桌面窗口。')
  return pid
}

function credentials() {
  let config
  try {
    const local = join(process.env.LOCALAPPDATA, 'DSH-Anki', 'codex', 'bridge.json')
    config = JSON.parse(readFileSync(local, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    throw Error('未安装 Codex 侧栏，请运行 scripts/codex.ps1 -Action Install。')
  }
  if (typeof config.node !== 'string' || resolve(config.node).toLowerCase() !== process.execPath.toLowerCase()
      || !/^[a-f0-9]{64}$/.test(config.key)) throw Error('Node 路径或侧栏配置已更改，请重新安装。')
  return Buffer.from(config.key, 'hex')
}

export function desktopController(parent = desktop()) {
  const key = credentials()
  return controller({ parent, send: frame => exchange(signed(frame, key)) })
}

// Browser pages and MCP Apps may only target their own full-width right pane.
export function panelCommand(entry, owner) {
  const cmd = parseCommand({ ...entry, id: owner })
  if (!cmd) return null
  if (cmd.rect) {
    const [x, y, w, h, vw, vh] = cmd.rect
    if (x || y || w !== vw || vh - h < 20 || vh - h > 220) return null
  }
  return cmd
}

export function makePanel(dock, { grace = 1400, idle = 120000, linger = 38000 } = {}) {
  const base = '/anki/' + randomBytes(24).toString('base64url') + '/'
  const owner = randomUUID()
  const assets = new Map([
    ['', ['text/html', read('panel.html').replace('PANEL_PID', String(process.pid))]],
    ['panel.css', ['text/css', read('panel.css')]],
    ['client.js', ['text/javascript', read('client.js')]],
    ['icon.svg', ['image/svg+xml', read('../assets/icon.svg')]],
  ])
  let current, endTimer, closeTimer, origin, host
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 6000, headersTimeout: 5000 }, (req, res) => {
    const reject = (code = 403) => res.writeHead(code).end()
    if (!host || req.headers.host !== host || !req.url.startsWith(base)
        || (req.headers.origin && req.headers.origin !== origin)) return reject()
    const path = req.url.slice(base.length)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    if (req.method === 'GET' && assets.has(path)) {
      const [type, content] = assets.get(path)
      return res.writeHead(200, { 'Content-Type': type + ';charset=utf-8' }).end(content)
    }
    if (req.headers['sec-fetch-site'] !== 'same-origin') return reject()
    // Electron can destroy the view without pagehide/beforeunload. The open
    // response is the lifetime of this document, including background tabs.
    if (req.method === 'GET' && path.startsWith('live/') && ID.test(path.slice(5))) {
      clearTimeout(endTimer)
      clearTimeout(closeTimer)
      const old = current
      current = { id: path.slice(5), res }
      if (old) old.res.end('event: replaced\ndata: stop\n\n')
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
      res.write('retry: 350\ndata: connected\n\n')
      const ping = setInterval(() => res.write(': keep\n\n'), 3000)
      res.on('close', () => {
        clearInterval(ping)
        if (current?.res !== res) return
        current = null
        closeTimer = setTimeout(() => {
          if (current) return
          void dock.request({ id: owner, op: 'quit' }).catch(() => {})
          // The controller can still be waiting for a cold-start pipe.
          endTimer = setTimeout(stop, linger)
        }, grace)
      })
      return
    }
    if (path !== 'window' || req.method !== 'POST') return reject(404)
    if (!current || req.headers.origin !== origin || req.headers['x-anki-view'] !== current.id
        || req.headers['content-type'] !== 'application/json') return reject()
    if (Number(req.headers['content-length']) > 1024) return reject(413)
    const sender = current
    let bytes = ''
    req.setEncoding('utf8')
    req.on('data', part => { if (bytes.length <= 1024) bytes += part })
    req.on('end', async () => {
      if (sender !== current || bytes.length > 1024) return reject(400)
      let entry
      try { entry = JSON.parse(bytes) } catch { return reject(400) }
      const cmd = panelCommand(entry, owner)
      if (!cmd) return reject(400)
      try {
        const state = await dock.request(cmd)
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ state }))
      } catch { reject(503) }
    })
  })
  server.maxConnections = 16
  function stop() {
    clearTimeout(closeTimer)
    clearTimeout(endTimer)
    current = null
    server.close()
    server.closeAllConnections()
    return dock.dispose()
  }
  return {
    open: () => new Promise((done, fail) => {
      server.once('error', fail).listen(0, '127.0.0.1', () => {
        host = '127.0.0.1:' + server.address().port
        origin = 'http://' + host
        endTimer = setTimeout(stop, idle)
        done(origin + base)
      })
    }),
    stop,
  }
}

async function serve(button) {
  const parent = desktop()
  // A requested button may stay queued while the thread is hidden. Keep the
  // unopened launcher valid for this desktop session, without launching Anki.
  const service = makePanel(desktopController(parent), button ? { idle: 86400000 } : {})
  const url = await service.open()
  if (button) {
    const check = setInterval(() => {
      try { process.kill(parent, 0) } catch {
        clearInterval(check)
        void service.stop()
      }
    }, 30000)
    check.unref()
  }
  process.stdout.write(JSON.stringify({ url }) + '\n')
}

// The CLI invocation returns immediately. The small local server exits by
// itself, even if the requested sidebar was never opened.
function launch(button) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [file, 'serve', ...(button ? ['button'] : [])], {
      detached: true, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
      // A long-lived view must not lock the marketplace directory on Windows.
      cwd: homedir(),
      env: childEnvironment(),
    })
    let raw = '', error = ''
    child.once('error', fail)
    child.stderr.on('data', b => { error += b })
    child.once('exit', () => fail(Error(error || '无法启动本机侧栏。')))
    child.stdout.on('data', chunk => {
      raw += chunk
      if (!raw.includes('\n')) return
      child.stdout.destroy()
      child.stderr.destroy()
      child.unref()
      done(raw.trim())
    })
  })
}

if (process.argv[1] && resolve(process.argv[1]) === file) {
  try {
    if (process.argv[2] === 'serve') await serve(process.argv[3] === 'button')
    else if (['open', 'button'].includes(process.argv[2])) {
      const { url } = JSON.parse(await launch(process.argv[2] === 'button'))
      console.log(JSON.stringify({ url: url + (process.argv[2] === 'button' ? '#button' : '') }))
    } else throw Error('Usage: node panel.mjs open|button')
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
}
