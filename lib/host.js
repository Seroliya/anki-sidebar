import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { LEASE_MS, PATH, readCommand } from './protocol.js'

export const inject = ['connection']

const account = createHash('sha256').update(homedir().toLowerCase()).digest('hex').slice(0, 16)
const pipe = '\\\\.\\pipe\\dsh-anki-panel-v1-' + account
const knownStates = new Set(['ready', 'syncing', 'covered', 'released', 'detached', 'busy',
  'starting', 'unavailable', 'unsupported', 'denied', 'small', 'closed', 'closing', 'occupied', 'waiting'])
const START_MS = 35000

// One short exchange per change. A crashed Host cannot keep Anki docked indefinitely.
export function exchange(message, address = pipe, deadline = 1800) {
  return new Promise(resolve => {
    const socket = createConnection(address)
    let reply = ''
    const timeout = setTimeout(() => finish('busy'), deadline)
    function finish(state) {
      clearTimeout(timeout)
      socket.destroy()
      resolve(state)
    }
    socket.setEncoding('utf8')
    socket.once('error', err => finish(['ENOENT', 'ECONNREFUSED'].includes(err.code) ? 'absent' : 'busy'))
    socket.once('end', () => finish('unavailable'))
    socket.once('connect', () => socket.write(JSON.stringify(message) + '\n'))
    socket.on('data', part => {
      reply += part
      if (reply.length > 128) return finish('unavailable')
      if (!reply.includes('\n')) return
      const state = reply.trim()
      finish(knownStates.has(state) ? state : 'unavailable')
    })
  })
}

// Keep provider secrets, Node options and Electron flags out of both child processes.
export function childEnvironment() {
  const allowed = /^(?:appdata|localappdata|programdata|programfiles(?:\(x86\))?|programw6432|commonprogramfiles(?:\(x86\))?|windir|systemroot|systemdrive|userprofile|homedrive|homepath|username|userdomain|computername|path|pathext|temp|tmp|comspec|lang|processor_architecture|number_of_processors|os|https?_proxy|no_proxy|all_proxy|anki_.+)$/i
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)))
}

export function startAnki(launchToken) {
  const roots = [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'),
    process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
  const exe = roots.filter(Boolean).map(root => join(root, 'Anki', 'anki.exe')).find(p => existsSync(p))
  if (!exe) return Promise.resolve(false)
  const env = childEnvironment()
  if (launchToken) env.DSH_ANKI_LAUNCH = launchToken
  return new Promise(resolve => {
    const child = spawn(exe, [], { detached: true, windowsHide: false, stdio: 'ignore',
      shell: false, cwd: homedir(), env })
    child.once('error', () => resolve(false))
    child.once('spawn', () => { child.unref(); resolve(true) })
  })
}

export function controller({ send = exchange, start = startAnki, clock = Date.now,
  parent = process.ppid, pid = process.pid } = {}) {
  let owner
  let parked
  let seenAt = 0
  let launchAt = -Infinity
  let launchToken
  let quitTimer
  let disposed = false
  let tail = Promise.resolve()
  const sendToAnki = (op, rect, take) => send({ v: 1, op, parent, pid,
    ...(rect ? { rect } : {}), ...(take === true ? { take: true } : {}) })

  function clearLaunch() {
    clearTimeout(quitTimer)
    launchToken = undefined
    launchAt = -Infinity
  }

  // A close can beat profile_did_open and its named pipe. Only a process
  // started by this launch may accept a delayed request. Reopening cancels it.
  async function quit() {
    const token = clock() - launchAt < START_MS ? launchToken : undefined
    const reply = await send({ v: 1, op: 'quit', parent, pid, ...(token ? { token } : {}) })
    if (token && reply === 'absent' && !disposed && clock() - launchAt < START_MS) {
      quitTimer = setTimeout(() => {
        void enqueue(() => {
          if (disposed || owner || token !== launchToken) return
          if (clock() - launchAt >= START_MS) return clearLaunch()
          return quit()
        })
      }, 400)
      quitTimer.unref()
      return 'closing'
    }
    clearLaunch()
    return reply === 'absent' ? 'released' : reply
  }

  async function handle(command) {
    const { id, op, rect } = command
    if (disposed) return 'closed'
    if (op !== 'place') {
      if (op === 'quit') {
        if (owner !== id && (owner || parked !== id)) return 'released'
        owner = parked = undefined
        return quit()
      }
      // A stale tab cleanup must never close a newer tab, even during a Session switch.
      if (owner !== id) return 'released'
      if (op !== 'cover') {
        parked = op === 'release' ? owner : undefined
        owner = undefined
      } else seenAt = clock()
      const result = await sendToAnki(op)
      if (op === 'cover' && ['absent', 'released', 'denied', 'occupied'].includes(result)) {
        if (['absent', 'released'].includes(result) && launchToken && clock() - launchAt < START_MS) {
          return 'starting'
        }
        owner = undefined
        clearLaunch()
      }
      return result === 'absent' ? 'released' : result
    }
    if (owner && owner !== id && !command.claim && clock() - seenAt < LEASE_MS) return 'occupied'
    clearTimeout(quitTimer)
    parked = undefined
    owner = id
    seenAt = clock()
    const result = await sendToAnki('place', rect, command.take)
    if (result !== 'absent') {
      if (result === 'occupied' || result === 'denied') {
        owner = undefined
        clearLaunch()
      }
      if (['ready', 'syncing', 'covered', 'small'].includes(result)) clearLaunch()
      return result
    }
    if (clock() - launchAt < START_MS) return 'starting'
    if (!command.launch) {
      owner = undefined
      return 'offline'
    }
    const token = randomUUID()
    if (!(await start(token))) {
      owner = undefined
      return 'missing'
    }
    launchToken = token
    launchAt = clock()
    return 'starting'
  }

  function enqueue(job) {
    const next = tail.then(job, job)
    tail = next.catch(() => {})
    return next
  }
  return {
    request: command => enqueue(() => handle(command)),
    dispose() {
      disposed = true
      clearLaunch()
      return enqueue(async () => {
        if (owner) await sendToAnki('release')
        owner = undefined
      })
    },
  }
}

export function apply(ctx) {
  const desktop = process.platform === 'win32' && basename(process.execPath).toLowerCase() === 'deepseek harness.exe'
    && ctx.get('profileContext')?.name === 'desktop' && Boolean(process.env.DSH_CLIENT_VERSION)
  const dock = controller()
  ctx.effect(() => () => dock.dispose(), 'anki-sidebar: restore window')
  ctx.connection.fetch.register({
    path: PATH, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (!desktop) return Response.json({ state: 'unsupported' })
      const command = await readCommand(request)
      if (!command) return Response.json({ state: 'invalid' }, { status: 400 })
      try {
        return Response.json({ state: await dock.request(command) }, { headers: { 'cache-control': 'no-store' } })
      } catch {
        return Response.json({ state: 'unavailable' })
      }
    },
  })
}
