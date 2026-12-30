// No card content or review keystrokes pass through the browser.
const get = selector => document.querySelector(selector)
const app = window.ankiView
const id = app ? null : crypto.randomUUID()
const view = get('main')
const tip = get('#tip'), resume = get('#resume'), detach = get('#detach'), quit = get('#quit')
const buttonOnly = Boolean(app) || location.hash === '#button'
// Two small cards distinguish overlapping tabs, even at identical dimensions.
// Keep the RGB quantization in sync with win32.panel_visible.
function swatches(pid) {
  const digit = shift => ((pid >>> shift) & 3) * 29
  get('.cards i').style.backgroundColor = 'rgb(' + [14 + digit(2), 79 + digit(4), 168 + digit(6)] + ')'
  get('.cards i + i').style.backgroundColor = 'rgb(' + [10 + digit(8), 131 + digit(10), 78 + digit(12)] + ')'
}
swatches(Number(document.documentElement.dataset.panel))
const copy = {
  launcher: ['Anki 侧栏', '在这里复习本机牌组，学习进度由 Anki 保存。', '打开 Anki'],
  connecting: ['正在连接 Anki…'],
  starting: ['正在打开 Anki…', '如果出现账户选择窗口，请在 Anki 中选择账户。'],
  busy: ['正在等待 Anki', '处理弹窗或退出 Anki 全屏后，侧栏会自动连接。'],
  ready: ['Anki 已连接', '点击桌面端的牌组开始复习。'],
  syncing: ['正在同步…'],
  covered: ['正在对齐 Anki 窗口', '请将此标签放在 Codex 右侧，保持底栏可见。', '重新定位'],
  waiting: ['等待侧栏可见', '请将此标签放在 Codex 右侧并露出底部的双色卡片，窗口会自动对齐。', '重新定位'],
  released: ['此侧栏已暂停', 'Anki 已关闭或已移到其他窗口。', '重新连接'],
  detached: ['已切换到独立窗口', '当前卡片和进度会保留，关闭此标签也能继续学习。', '回到侧栏'],
  occupied: ['Anki 正在另一栏中使用', '可以把同一个窗口移到这里，接着复习当前卡片。', '在此继续'],
  offline: ['Anki 已退出', '再次打开后，可以从上次的牌组继续复习。', '打开 Anki'],
  missing: ['没有找到 Anki', '请手动打开本机 Anki 桌面版，再连接侧栏。', '重新连接'],
  denied: ['Anki 插件未就绪', '确认两个程序由同一 Windows 用户运行。更新插件后，请重新启动 Anki。', '重新连接'],
  small: ['侧栏空间不足', '请拉宽右侧栏，或恢复默认网页缩放。'],
  unavailable: ['暂时无法连接', '请确认本机 Anki 侧栏插件已启用。', '重试'],
  lost: ['侧栏连接已断开', '请从右栏「＋」的插件菜单重新打开，或在会话中输入「打开 Anki 侧栏」。'],
  closing: ['正在退出 Anki…', '如有尚未保存的编辑，请处理 Anki 的提示。'],
  requested: ['已请求退出 Anki', 'Anki 会在保存和同步完成后退出。如有编辑提示，请在 Anki 中处理。', '打开 Anki'],
}
let status, serial = 0, next, busy = false, changed = false
let first = true, take = false, online = false, paused = buttonOnly, owns = false
let started = 0
function show(state) {
  if (status === state) return
  status = state
  const [title, detail, action] = copy[state] || copy.unavailable
  get('h1').textContent = title
  get('p').textContent = detail || ''
  resume.hidden = !action
  resume.textContent = action || ''
  detach.hidden = !['ready', 'covered'].includes(state)
  quit.hidden = !owns || state === 'closing'
  tip.textContent = state === 'syncing' ? '正在同步 · 完成后即可复习'
    : state === 'ready' ? '空格翻面 · 1–4 评分' : state === 'launcher' ? '点击按钮后才会启动 Anki' : 'Anki 桌面端'
  if (state === 'launcher') resume.focus({ preventScroll: true })
}

function measure() {
  const box = view.getBoundingClientRect()
  const scale = devicePixelRatio
  const w = Math.round(box.width * scale), h = Math.round(box.height * scale)
  const vh = Math.round(get('footer').getBoundingClientRect().bottom * scale)
  if (box.width < 230 || box.height < 180 || w < 230 || h < 180 || vh > 32768) return null
  return [0, 0, w, h, w, vh]
}

async function send(data) {
  if (app) return app.send(data)
  const res = await fetch('window', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Anki-View': id },
    body: JSON.stringify(data), signal: AbortSignal.timeout(3600),
  })
  if (!res.ok) throw Error('panel')
  return (await res.json()).state
}
function schedule(delay = 0) {
  clearTimeout(next)
  if (!online || paused) return
  if (busy) changed = true
  else next = setTimeout(tick, delay)
}
async function tick() {
  if (busy || !online || paused) return
  const key = serial
  const rect = measure()
  const visible = Boolean(rect && !document.hidden)
  if (!rect) show('small')
  if (!visible && !owns) return
  const launch = visible && first
  if (launch) {
    first = false
    started = performance.now()
  }
  const data = visible ? { op: 'place', rect, launch, take: take && launch } : { op: 'cover' }
  if (launch) take = false
  busy = true
  let ms = 1400
  try {
    const result = await send(data)
    if (key !== serial || !online) return
    if (['occupied', 'offline', 'missing', 'denied', 'closed', 'released'].includes(result)) {
      paused = true
      owns = false
    } else if (visible && ['ready', 'syncing', 'starting', 'covered'].includes(result)) owns = true
    if (visible || paused) show(result)
    ms = result === 'starting' ? (performance.now() - started < 5000 ? 55 : 250)
      : ['covered', 'syncing', 'busy', 'waiting'].includes(result) ? 300 : 1300
  } catch {
    if (key === serial && online) show('unavailable')
  } finally {
    busy = false
    schedule(changed ? 0 : ms)
    changed = false
  }
}
function retry() {
  if (!app && location.hash === '#button') history.replaceState(null, '', location.pathname)
  serial++
  paused = false
  first = true
  take = status === 'occupied'
  show('connecting')
  schedule()
}
async function finish(op) {
  const key = ++serial
  paused = true
  if (!app && op === 'quit') history.replaceState(null, '', location.pathname + '#button')
  clearTimeout(next)
  show(op === 'quit' ? 'closing' : 'connecting')
  try {
    const state = await send({ op })
    if (key !== serial) return
    owns = false
    if (op === 'quit' && state === 'closing') {
      // The process may still be finishing sync or waiting for its own editor.
      setTimeout(() => { if (key === serial) show('requested') }, 1400)
    } else show(state === 'detached' ? 'detached' : state === 'released' ? 'offline' : 'unavailable')
  } catch { if (key === serial) show('unavailable') }
}
resume.onclick = retry
quit.onclick = () => finish('quit')
detach.onclick = () => finish('detach')
if (buttonOnly) show('launcher')
function connected() {
  online = true
  if (paused && status === 'lost') show('offline')
  schedule()
}
function disconnected() {
  online = false
  show('lost')
}
if (app) {
  app.connect(swatches).then(connected, disconnected)
} else {
  const stream = new EventSource('live/' + id)
  stream.onmessage = connected
  stream.onerror = disconnected
  stream.addEventListener('replaced', () => {
    stream.close()
    disconnected()
  })
}
new ResizeObserver(() => schedule()).observe(view)
for (const event of ['focus', 'visibilitychange', 'resize', 'pageshow']) {
  window.addEventListener(event, () => schedule(), true)
}
