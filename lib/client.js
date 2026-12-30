// DSH loads browser plugins from its own module registry. Use the shell's React instance.
window.__ModuleLoader__.load({
  id: 'dsh-anki-sidebar',
  factory: require => {
    const { createElement: h, useLayoutEffect, useRef, useState } = require('react')
    const ID = 'dsh-anki-sidebar'
    const KIND = 'anki'
    const CMD = 'anki.open'
    const title = () => 'Anki'
    // Only one Anki window can be managed. Keep its last owner even after a
    // visibility change, so closing a background tab also closes a parked Anki.
    let managed

    function closeTab(sessionId, tab) {
      if (!managed || managed.sessionId !== sessionId || managed.tabId !== tab.id) return
      const ticket = managed
      managed = undefined
      ticket.closing = true
      void rpc({ id: ticket.id, op: 'quit' }).catch(() => {})
    }

    function Icon({ size = 24, className } = {}) {
      return h('svg', { width: size, height: size, className, viewBox: '0 0 32 32', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 3, y: 7, width: 17, height: 21, rx: 3, fill: '#88b9ff', transform: 'rotate(-10 12 17)' }),
        h('rect', { x: 10, y: 4, width: 18, height: 22, rx: 3.5, fill: '#397eed', transform: 'rotate(7 19 15)' }),
        h('path', { d: 'M19 8.4 20.7 13 25 14.6 20.7 16.2 19 21 17.3 16.2 13 14.6 17.3 13Z', fill: 'white' }))
    }

    const messages = {
      connecting: ['正在连接 Anki…', ''],
      starting: ['正在打开 Anki…', '如需选择账户，请在 Anki 中选择。'],
      busy: ['等待 Anki 就绪', '请先关闭弹窗或退出 Anki 全屏。准备好后会自动连接。'],
      detached: ['已切换到独立窗口', '当前卡片和学习进度会保留。', '回到侧栏'],
      occupied: ['Anki 已在另一栏显示', '同一时间只在一个位置复习。', '在此继续'],
      disconnected: ['Anki 已断开', '重新打开 Anki 后，可以从原来的牌组继续学习。', '打开 Anki'],
      offline: ['尚未连上 Anki', '请检查 Anki「工具 → 插件」中的 DSH · Anki 侧栏是否已启用。首次安装后需重启 Anki。', '重新连接'],
      unsupported: ['需要 Windows 桌面版', '请在本机 DeepSeek Harness 桌面端打开这个标签页。'],
      missing: ['没有找到 Anki', '请手动打开本机 Anki 桌面端，然后重新连接。', '重新连接'],
      denied: ['未连接到本机 Anki', '请确认两个应用由同一 Windows 用户运行，且侧栏插件版本一致。', '重新连接'],
      small: ['侧栏空间不足', '请拉宽右侧栏或使用面板右上角的全屏按钮。'],
      unavailable: ['暂时无法连接', '检查 Anki 窗口和 DSH 连接后重试。', '重试'],
    }
    const subtle = 'var(--dsw-alias-label-secondary, #888)'
    const button = { font: 'inherit', color: 'inherit', background: 'transparent', border: 0,
      borderRadius: 7, padding: '4px 7px', cursor: 'pointer', display: 'inline-flex',
      alignItems: 'center', gap: 5, flexShrink: 0, whiteSpace: 'nowrap' }

    async function rpc(data) {
      const response = await fetch('api/dsh-anki/panel', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data), signal: AbortSignal.timeout(4500), cache: 'no-store',
      })
      if (!response.ok) throw new Error('DSH ' + response.status)
      return (await response.json()).state
    }

    function measure(el) {
      if (document.hidden || !el.isConnected) return { op: 'cover' }
      const box = el.getBoundingClientRect()
      const x = Math.max(0, Math.round(box.left))
      const y = Math.max(0, Math.round(box.top))
      const w = Math.min(innerWidth, Math.round(box.right)) - x
      const h = Math.min(innerHeight, Math.round(box.bottom)) - y
      if (w < 230 || h < 180) return { op: 'cover', small: true }
      // Leave native content out of the way of shell menus, drawers and modal dialogs.
      if (box.width > w + 3 || box.height > h + 3) return { op: 'cover' }
      for (const dx of [6, w / 2, w - 6]) {
        for (const dy of [6, h / 2, h - 6]) {
          const onTop = document.elementFromPoint(x + dx, y + dy)
          if (!onTop || !el.contains(onTop)) return { op: 'cover' }
        }
      }
      return { op: 'place', rect: [x, y, w, h, innerWidth, innerHeight] }
    }

    function attach(element, setStatus, sessionId, tabId) {
      const id = crypto.randomUUID()
      const ticket = { sessionId, tabId, id, closing: false }
      let inflight = false
      let disposed = false
      let paused = false
      let first = true
      let previous = ''
      let next = 0
      let requested = false
      let ownsDock = false
      let connected = false
      let stopState = false
      let take = false
      let startupTimer
      let startedAt = 0

      async function tick() {
        if (inflight || disposed || paused || stopState || ticket.closing) return
        const data = measure(element)
        const key = JSON.stringify(data)
        const now = performance.now()
        if (key === previous && now < next) return
        previous = key
        if (data.small) setStatus('small')
        if (data.op === 'cover' && !ownsDock) return
        inflight = true
        const launch = data.op === 'place' && first
        if (launch) {
          first = false
          startedAt = now
        }
        if (data.op === 'place') {
          if (launch) managed = ticket
          ownsDock = true
        }
        try {
          const transfer = take && launch
          if (launch) take = false
          const state = await rpc({ id, op: data.op, rect: data.rect, launch, claim: launch,
            ...(transfer ? { take: true } : {}) })
          if (disposed || paused || ticket.closing) return
          if (state === 'occupied' || state === 'released') ownsDock = false
          if (state === 'ready' || state === 'syncing') connected = true
          if (data.op === 'place' && state !== 'covered') {
            setStatus(state === 'offline' && connected ? 'disconnected' : state)
          }
          stopState = ['occupied', 'offline', 'missing', 'unsupported', 'denied', 'closed', 'released'].includes(state)
          if (data.op === 'cover' && stopState) setStatus(state === 'released' ? 'disconnected' : state)
          if (stopState && managed === ticket) managed = undefined
          // The add-on can accept the first placement before auto-sync. Poll
          // quickly only during cold start, then return to the normal heartbeat.
          clearTimeout(startupTimer)
          const fast = state === 'starting' && performance.now() - startedAt < 5000
          const delay = fast ? 55 : state === 'starting' || state === 'syncing' ? 240
            : state === 'ready' || state === 'covered' ? 1800 : state === 'busy' ? 400 : 1100
          next = performance.now() + delay
          if (fast) startupTimer = setTimeout(tick, delay + 1)
        } catch {
          if (!disposed && !paused) setStatus('unavailable')
          next = performance.now() + 1800
        } finally {
          inflight = false
          if (requested && !disposed) {
            requested = false
            void tick()
          }
        }
      }

      function wake() {
        if (inflight) requested = true
        else void tick()
      }
      const ro = new ResizeObserver(wake)
      ro.observe(element)
      const events = ['visibilitychange', 'focusin', 'transitionend', 'pointerup']
      for (const event of events) document.addEventListener(event, wake, true)
      const timer = setInterval(tick, 140)
      void tick()
      return {
        retry() {
          take = true
          first = true
          connected = false
          paused = stopState = false
          previous = ''
          setStatus('connecting')
          wake()
        },
        detach() {
          paused = true
          ownsDock = false
          if (managed === ticket) managed = undefined
          setStatus('detached')
          void rpc({ id, op: 'detach' }).catch(() => { if (!disposed) setStatus('unavailable') })
        },
        dispose() {
          disposed = true
          clearTimeout(startupTimer)
          clearInterval(timer)
          ro.disconnect()
          for (const event of events) document.removeEventListener(event, wake, true)
          if (ownsDock && !ticket.closing) void rpc({ id, op: 'release' }).catch(() => {})
        },
      }
    }

    function Body({ useTabInfo, sessionId }) {
      const { tab } = useTabInfo()
      const area = useRef(null)
      const link = useRef(null)
      const [status, setStatus] = useState('connecting')
      useLayoutEffect(() => {
        if (!tab.visible || !area.current) return
        setStatus('connecting')
        const connection = attach(area.current, setStatus, sessionId, tab.id)
        link.current = connection
        const stop = () => {
          if (link.current !== connection) return
          link.current = null
          connection.dispose()
        }
        tab.signal.addEventListener('abort', stop, { once: true })
        return () => {
          tab.signal.removeEventListener('abort', stop)
          stop()
        }
      }, [sessionId, tab.visible, tab.id, tab.signal])

      const ready = status === 'ready'
      const syncing = status === 'syncing'
      const copy = messages[status] || messages.unavailable
      const retry = () => link.current?.retry()
      const popOut = () => link.current?.detach()
      return h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', width: '100%',
        minHeight: 0, overflow: 'hidden', color: 'var(--dsw-alias-label-primary, inherit)' } },
      h('div', { ref: area, 'data-anki-viewport': '', style: {
        flex: '1 1 0', minHeight: 0, display: 'grid', placeItems: 'center', overflow: 'hidden' } },
      ready || syncing ? null : h('div', { role: 'status', style: { display: 'grid', justifyItems: 'center',
        padding: 20, textAlign: 'center', gap: 10, maxWidth: 310, lineHeight: 1.6 } },
      h(Icon, { size: 42 }),
      h('strong', { style: { fontSize: 15, fontWeight: 550 } }, copy[0]),
      copy[1] && h('span', { style: { color: subtle, fontSize: 13 } }, copy[1]),
      copy[2] && h('button', { type: 'button', onClick: retry, style: { ...button, marginTop: 4,
        background: '#2563cf', color: 'white', fontSize: 13, padding: '6px 15px' } }, copy[2]))),
      h('div', { style: { minHeight: 33, flex: '0 0 auto', display: 'flex', justifyContent: 'space-between',
        gap: 5, alignItems: 'center', padding: '0 7px 0 12px', fontSize: 12, color: subtle,
        borderTop: '1px solid color-mix(in srgb, currentColor 18%, transparent)' } },
      h('span', { style: { whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' } },
        syncing ? '正在同步 · 完成后即可复习' : ready ? '空格翻面 · 1–4 评分' : 'Anki 桌面端'),
      ready && h('button', { type: 'button', onClick: popOut, title: '恢复 Anki 独立窗口', style: button },
        '独立窗口', h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true,
          fill: 'none', strokeWidth: 1.4, stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M9 2h5v5m0-5L7 9M6 3H3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-3' })))))
    }

    function apply(ctx) {
      // The close hook runs before DSH commits the removal. Abort also fires
      // during plugin unloading and must never be treated as a request to quit.
      ctx.effect(() => ctx.sidebarRight.registerCloseHandler(KIND, closeTab), 'anki-sidebar: close tab')
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: ID, kind: KIND, title, keepMounted: true,
        guide: [{ id: 'review', order: 35, commandId: CMD, title, description: () => '复习本机卡片', icon: Icon }],
      }), 'anki-sidebar: tab')
      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register({ name: 'sidebar.right.pane.tab', key: ID }, Body)), 'anki-sidebar: body')
      ctx.inject(['shortcuts'], scope => {
        const open = {
          id: CMD, label: () => '打开 Anki 侧栏', aliases: ['Anki', '复习卡片', 'flashcards'],
          regions: ['page', 'editable', 'terminal'], modals: [],
          resolve: ({ target: element, modal }) => {
            if (modal) return { status: 'pass' }
            const target = scope.sidebarRight.commandTarget(scope.sidebarRight.isExpanded() ? element : null)
            if (!target) return { status: 'blocked', reason: '请先打开一个会话' }
            return { status: 'handled', run() {
              scope.sidebarRight.openTabFromTarget(KIND, target)
              if (!scope.sidebarRight.isExpanded()) scope.sidebarRight.toggleExpanded()
            } }
          },
        }
        scope.effect(() => {
          try {
            return scope.shortcuts.register({ ...open, defaults: {
              'desktop:windows': { code: 'KeyK', modifiers: ['primary', 'alt'] },
            } })
          } catch {
            return scope.shortcuts.register({ ...open, defaults: {} })
          }
        }, 'anki-sidebar: shortcut')
        // Some Windows input methods deliver a key value without a physical
        // scan code. Native DSH shortcuts consume the usual keydown before it
        // reaches the page. Only accept the unhandled, still-bound default.
        if (scope.shortcuts.runtime === 'desktop' && scope.shortcuts.platform === 'windows') {
          scope.effect(() => {
            function onKey(e) {
              if (!e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey || !e.isTrusted || e.repeat
                || e.defaultPrevented || e.isComposing || e.getModifierState('AltGraph')
                || e.key.toLowerCase() !== 'k') return
              if (document.querySelector('[role="dialog"], [aria-modal="true"], [data-menu-popup]')) return
              const item = scope.shortcuts.catalog.getSnapshot().find(entry => entry.id === CMD)
              if (!item?.binding || item.issue || item.conflicts.length || item.modified
                || item.binding.code !== 'KeyK' || item.binding.secondCode
                || item.binding.modifiers.join('+') !== 'control+alt') return
              const action = open.resolve({ target: e.target, modal: null })
              if (action.status !== 'handled') return
              e.preventDefault()
              action.run()
            }
            window.addEventListener('keydown', onKey)
            return () => window.removeEventListener('keydown', onKey)
          }, 'anki-sidebar: unhandled shortcut')
        }
      })
    }
    return { inject: ['slots', 'sidebarRight', 'sidebarRightTabs'], apply }
  },
})
