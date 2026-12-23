import { HomeAgentDraft } from './HomeAgentDraft'
import { HomeActivityCard } from './HomeActivityCard'
import appIcon from '../../../../../resources/icons/opswharf.svg'
import { ContinueTasks } from '../layout/ContinueTasks'
import { TaskHistoryButton } from '../layout/TaskHistory'
import {
  Boxes,
  Command,
  Database,
  Download,
  Layers,
  Loader2,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Server,
  Settings2,
  Sparkles,
  X
} from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { notify } from '../../lib/feedback'
import { cx } from '../../lib/cx'
import { useConnectionStore } from '../../stores/connection.store'
import { useLayoutStore } from '../../stores/layout.store'
import { useUiStore } from '../../stores/ui.store'
import { useWorkspaceStore, type SqlTab } from '../../stores/workspace.store'
import { MongoWorkspace } from './MongoWorkspace'
import { RedisWorkspace } from './RedisWorkspace'
import { SqlWorkspace } from './SqlWorkspace'
import { SshWorkspace } from './SshWorkspace'

function WelcomeHome() {
  const collapsed = useLayoutStore(s => s.aiCollapsed)
  const visible = useUiStore((s) => s.view === 'workbench')
  const items = useConnectionStore((s) => s.items)
  const openSqlTab = useWorkspaceStore((s) => s.openSqlTab)
  const openRedisTab = useWorkspaceStore((s) => s.openRedisTab)
  const openSshTab = useWorkspaceStore((s) => s.openSshTab)
  const openMongoTab = useWorkspaceStore((s) => s.openMongoTab)
  const requestNewConnection = useUiStore((s) => s.requestNewConnection)
  const openPalette = useUiStore((s) => s.openPalette)
  const setView = useUiStore((s) => s.setView)

  const recent = items.slice(0, 4)

  const actions = [
    {
      label: '新建连接',
      hint: '数据库、Redis 或 SSH 主机',
      icon: Plus,
      run: requestNewConnection
    },
    {
      label: '命令面板',
      hint: 'Ctrl K 快速跳转',
      icon: Command,
      run: openPalette
    },
    {
      label: '设置',
      hint: '外观、编辑器与安全',
      icon: Settings2,
      run: () => setView('settings')
    }
  ]

  return (
    <div className="relative flex h-full justify-center overflow-y-auto px-6 pb-6 pt-[151px]">
      <div
        aria-hidden
        className="hero-glow pointer-events-none absolute left-1/2 top-2 h-64 w-[min(520px,100%)] -translate-x-1/2 rounded-full opacity-80"
      />
      <div className="relative w-full max-w-[640px] pb-4">
        <div aria-hidden className="h-7" />
        <div className="text-center">
          {visible && (
            <div className="relative mx-auto mb-3 h-[60px] w-[60px]">
              <span className="absolute inset-0 -z-10 rounded-[24px] bg-brand/25 blur-2xl" aria-hidden />
              <img
                src={appIcon}
                alt=""
                width={60}
                height={60}
                draggable={false}
                className="h-full w-full drop-shadow-[0_10px_20px_rgba(30,29,26,0.18)]"
              />
            </div>
          )}
          <h1 className="text-[30px] font-semibold leading-9 tracking-[-0.03em] text-ink">OpsWharf</h1>
          <p className="mx-auto mt-2 max-w-sm text-body text-muted">
            本地直连的 AI 运维工作台
          </p>
        </div>
        {visible && collapsed && <HomeAgentDraft />}
        <div className="my-5 flex flex-wrap items-center justify-center gap-2">
          {actions.slice(0, 2).map(({label, icon: Icon, run, hint}) => (
            <button key={label} type="button" title={hint} onClick={run}
              className="btn btn-ghost gap-2 text-[12px] text-muted hover:text-ink">
              <Icon size={15} />{label}
            </button>
          ))}
          <TaskHistoryButton inline />
          {actions.slice(2).map(({label, icon: Icon, run, hint}) => (
            <button key={label} type="button" title={hint} onClick={run}
              className="btn btn-ghost gap-2 text-[12px] text-muted hover:text-ink">
              <Icon size={15} />{label}
            </button>
          ))}
        </div>
        {visible && <ContinueTasks hideEmpty />}
        {recent.length > 0 && (
          <div className="mt-5">
            <p className="mb-2.5 flex items-center gap-2 px-1 text-[11px] font-semibold tracking-[0.05em] text-muted/80">
              快速连接
              <span className="h-px flex-1 bg-line" aria-hidden />
            </p>
            <div className="flex flex-wrap gap-2">
              {recent.map((item) => {
                const Icon =
                  item.type === 'mongodb'
                    ? Boxes
                    : item.type === 'mysql' || item.type === 'postgres' || item.type === 'sqlite'
                      ? Database
                      : item.type === 'redis'
                        ? Layers
                        : Server
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setView('workbench')
                      if (
                        item.type === 'mysql' ||
                        item.type === 'postgres' ||
                        item.type === 'sqlite'
                      ) {
                        openSqlTab(item)
                      } else if (item.type === 'mongodb') openMongoTab(item)
                      else if (item.type === 'redis') openRedisTab(item)
                      else openSshTab(item)
                    }}
                    className="flex items-center gap-2 rounded-2xl border border-line bg-panel py-1.5 pl-1.5 pr-3.5 text-[12px] text-muted shadow-[var(--app-shadow-card)] transition-all duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:bg-panel-soft hover:text-ink hover:shadow-[var(--app-shadow-hover)]"
                  >
                    <span className={`conn-icon conn-icon-${item.type} h-7 w-7 rounded-lg`}>
                      <Icon size={13} />
                    </span>
                    <span className="max-w-40 truncate">{item.name}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
        <HomeActivityCard />
      </div>
    </div>
  )
}

export function WorkspaceArea() {
  const tabs = useWorkspaceStore((s) => s.tabs)
  const activeId = useWorkspaceStore((s) => s.activeId)
  const setActive = useWorkspaceStore((s) => s.setActive)
  const closeTab = useWorkspaceStore((s) => s.closeTab)
  const closedTabs = useWorkspaceStore((s) => s.closedTabs)
  const restoreClosedTab = useWorkspaceStore((s) => s.restoreClosedTab)
  const restoreAllClosedTabs = useWorkspaceStore((s) => s.restoreAllClosedTabs)
  const view = useUiStore((s) => s.view)
  const renameTab = useWorkspaceStore((s) => s.renameTab)
  const setTabPinned = useWorkspaceStore((s) => s.setTabPinned)
  const moveTab = useWorkspaceStore((s) => s.moveTab)
  const setAiCollapsed = useLayoutStore((s) => s.setAiCollapsed)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const suppressClickUntilRef = useRef(0)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const settleCleanupRef = useRef<(() => void) | null>(null)
  const setNotice = (message: string | null, kind: 'success' | 'error' = 'success'): void => {
    if (message) notify(message, kind)
  }
  const tabListRef = useRef<HTMLDivElement>(null)
  const hasTabs = tabs.length > 0
  const [visited, setVisited] = useState<Set<string>>(() => new Set(activeId ? [activeId] : []))

  useEffect(() => {
    if (activeId) {
      setVisited((previous) =>
        previous.has(activeId) ? previous : new Set([...previous, activeId])
      )
    }
  }, [activeId])

  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 't' &&
        !document.querySelector('[aria-modal="true"]')
      ) {
        event.preventDefault()
        restoreClosedTab()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [restoreClosedTab])

  useEffect(() => {
    const node = tabListRef.current
    if (!node) return
    const reveal = (): void => {
      const selected = node.querySelector('[aria-selected="true"]')
      selected?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(node)
    return () => observer.disconnect()
  }, [activeId, tabs.length])

  // 标签较多时支持鼠标滚轮横向滑动
  useEffect(() => {
    if (!hasTabs) return
    const node = tabListRef.current
    if (!node) return
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey || event.metaKey) return
      if (dragCleanupRef.current) return
      if (node.scrollWidth <= node.clientWidth + 1) return
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      if (!event.deltaY) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 320 : 1
      node.scrollLeft += event.deltaY * unit
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [hasTabs])

  useEffect(() => {
    if (!menu) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setMenu(null)
      }
    }
    const close = (): void => setMenu(null)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.()
      settleCleanupRef.current?.()
    }
  }, [])

  const exportable = tabs.filter(
    (tab): tab is SqlTab => tab.kind === 'sql' && tab.result !== null
  )
  const menuTab = menu ? (tabs.find((tab) => tab.id === menu.tabId) ?? null) : null

  function beginRename(id: string, title: string): void {
    setEditingId(id)
    setDraftTitle(title)
  }

  // 按住标签拖动排序：被拖标签跟随指针滑动，其余标签平滑让位，松手回落到位
  function beginTabDrag(event: ReactPointerEvent<HTMLButtonElement>, tabId: string): void {
    if (event.button !== 0 || editingId === tabId) return
    dragCleanupRef.current?.()
    settleCleanupRef.current?.()
    const pointerId = event.pointerId
    const tabElement = event.currentTarget
    const list = tabListRef.current
    if (!list) return

    const startX = event.clientX
    const startY = event.clientY
    const startScroll = list.scrollLeft
    const maxScroll = Math.max(0, list.scrollWidth - list.clientWidth)
    const itemEls = Array.from(list.querySelectorAll<HTMLElement>('[data-tab-id]'))
    const fromIndex = itemEls.findIndex((el) => el.dataset.tabId === tabId)
    if (fromIndex < 0) return
    const dragEl = itemEls[fromIndex]
    const metrics = itemEls.map((el) => {
      const rect = el.getBoundingClientRect()
      return {
        el,
        left: rect.left,
        right: rect.right,
        width: rect.width,
        center: rect.left + rect.width / 2
      }
    })
    const dragMetrics = metrics[fromIndex]
    const shiftDistance = dragMetrics.width + (metrics.length > 1 ? Math.max(0, metrics[1].left - metrics[0].right) : 0)

    let active = false
    let lastX = startX
    let raf = 0
    let targetIndex = fromIndex

    const applyShifts = (target: number): void => {
      metrics.forEach((item, index) => {
        if (index === fromIndex) return
        let offset = 0
        if (target > fromIndex && index > fromIndex && index <= target) offset = -shiftDistance
        else if (target < fromIndex && index >= target && index < fromIndex) offset = shiftDistance
        item.el.style.transform = offset ? `translate3d(${offset}px, 0, 0)` : ''
      })
    }

    const updateDrag = (clientX: number): void => {
      const scrollDelta = list.scrollLeft - startScroll
      const dx = clientX - startX + scrollDelta
      dragEl.style.transform = `translate3d(${dx}px, 0, 0) scale(1.03)`
      const desiredCenter = dragMetrics.center + (clientX - startX)
      let nextTarget = 0
      metrics.forEach((item, index) => {
        if (index === fromIndex) return
        if (item.center - scrollDelta < desiredCenter) nextTarget += 1
      })
      if (nextTarget !== targetIndex) {
        targetIndex = nextTarget
        applyShifts(targetIndex)
      }
    }

    const autoScrollTick = (): void => {
      if (!active) return
      const rect = list.getBoundingClientRect()
      let nextScroll = list.scrollLeft
      if (lastX < rect.left + 28) nextScroll = Math.max(0, nextScroll - 14)
      else if (lastX > rect.right - 28) nextScroll = Math.min(maxScroll, nextScroll + 14)
      if (nextScroll !== list.scrollLeft) {
        list.scrollLeft = nextScroll
        updateDrag(lastX)
      }
      raf = window.requestAnimationFrame(autoScrollTick)
    }

    const removeListeners = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      if (raf) window.cancelAnimationFrame(raf)
      raf = 0
    }

    const restoreChrome = (): void => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      list.style.overflowX = ''
      try {
        if (tabElement.hasPointerCapture(pointerId)) tabElement.releasePointerCapture(pointerId)
      } catch {
        // 元素已卸载时忽略
      }
    }

    const clearInlineStyles = (): void => {
      for (const item of metrics) {
        item.el.style.transition = ''
        item.el.style.transform = ''
      }
      dragEl.style.willChange = ''
      dragEl.style.zIndex = ''
    }

    function finish(upEvent: PointerEvent): void {
      if (upEvent.pointerId !== pointerId) return
      removeListeners()
      if (!active) {
        if (dragCleanupRef.current === cancel) dragCleanupRef.current = null
        return
      }
      active = false
      const visualLeft = dragEl.getBoundingClientRect().left

      // 同帧完成「清掉让位偏移 + 更新排序」，避免中间态闪烁
      flushSync(() => {
        clearInlineStyles()
        dragEl.style.transition = 'none'
        dragEl.style.transform = ''
        moveTab(tabId, targetIndex)
        setDraggingId(null)
      })
      restoreChrome()
      suppressClickUntilRef.current = performance.now() + 200

      const finalLeft = dragEl.getBoundingClientRect().left
      const delta = visualLeft - finalLeft
      const clearSettle = (): void => {
        dragEl.removeEventListener('transitionend', onSettled)
        dragEl.style.transition = ''
        dragEl.style.transform = ''
        dragEl.style.willChange = ''
        dragEl.style.zIndex = ''
        if (settleCleanupRef.current === clearSettle) settleCleanupRef.current = null
      }
      const onSettled = (): void => {
        window.clearTimeout(settleTimer)
        clearSettle()
      }
      let settleTimer = 0
      if (Math.abs(delta) > 0.5) {
        dragEl.style.transform = `translate3d(${delta}px, 0, 0) scale(1.03)`
        void dragEl.offsetWidth
        dragEl.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)'
        dragEl.style.transform = 'translate3d(0, 0, 0) scale(1)'
        dragEl.addEventListener('transitionend', onSettled, { once: true })
        settleTimer = window.setTimeout(clearSettle, 240)
        settleCleanupRef.current = clearSettle
      } else {
        clearSettle()
      }
      if (dragCleanupRef.current === cancel) dragCleanupRef.current = null
    }

    const cancel = (): void => {
      removeListeners()
      if (active) {
        active = false
        clearInlineStyles()
        restoreChrome()
      }
      if (dragCleanupRef.current === cancel) dragCleanupRef.current = null
    }

    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return
      lastX = moveEvent.clientX
      if (!active) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 6) return
        active = true
        setMenu(null)
        setDraggingId(tabId)
        document.body.style.cursor = 'grabbing'
        document.body.style.userSelect = 'none'
        list.style.overflowX = 'hidden'
        dragEl.style.zIndex = '20'
        dragEl.style.transition = 'none'
        dragEl.style.willChange = 'transform'
        for (const item of metrics) {
          if (item.el === dragEl) continue
          item.el.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)'
        }
        try {
          tabElement.setPointerCapture(pointerId)
        } catch {
          // 指针捕获不可用时仍可通过窗口监听完成拖动
        }
        raf = window.requestAnimationFrame(autoScrollTick)
      }
      moveEvent.preventDefault()
      updateDrag(moveEvent.clientX)
    }

    window.addEventListener('pointermove', onMove, { passive: false })
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    dragCleanupRef.current = cancel
  }

  function commitRename(): void {
    if (editingId) renameTab(editingId, draftTitle)
    setEditingId(null)
  }

  async function handleExportAll(): Promise<void> {
    if (exportable.length === 0) return
    setNotice(null)
    try {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
      const result = await window.api.query.exportAll({
        defaultName: `sql-results-${stamp}.json`,
        datasets: exportable.map((tab) => ({
          name: tab.title,
          columns: tab.result?.columns ?? [],
          rows: tab.result?.rows ?? []
        }))
      })
      setNotice(result.saved ? `已导出全部结果：${result.path}` : null)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '导出失败', 'error')
    }
  }

  if (tabs.length === 0) {
    return (
      <div className="relative h-full">
        {closedTabs.length > 0 && (
          <button
            type="button"
            onClick={restoreAllClosedTabs}
            title={`恢复最近关闭的 ${closedTabs.length} 个标签`}
            className="btn btn-secondary absolute right-4 top-4 z-10"
          >
            <RotateCcw size={14} />
            {closedTabs.length > 1 ? `恢复 ${closedTabs.length} 个标签` : '恢复标签'}
          </button>
        )}
        <WelcomeHome />
      </div>
    )
  }

  return (
    <div className="relative flex h-full flex-col">
      {/* BoardUI 胶囊标签栏 */}
      <div className="flex h-12 shrink-0 items-center gap-2 px-3">
        <div
          ref={tabListRef}
          role="tablist"
          aria-label="工作区标签"
          onClickCapture={(event) => {
            if (performance.now() < suppressClickUntilRef.current) {
              suppressClickUntilRef.current = 0
              event.preventDefault()
              event.stopPropagation()
            }
          }}
          className="scrollbar-none flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overscroll-x-contain rounded-2xl bg-panel-soft p-1"
        >
          {tabs.map((tab, tabIndex) => {
            const isActive = tab.id === activeId
            const Icon =
              tab.kind === 'mongo'
                ? Boxes
                : tab.kind === 'redis'
                  ? Layers
                  : tab.kind === 'ssh'
                    ? Server
                    : Database
            return (
              <div
                key={tab.id}
                role="presentation"
                data-tab-id={tab.id}
                onContextMenu={(event) => {
                  event.preventDefault()
                  const menuWidth = 168
                  const menuHeight = 84
                  setMenu({
                    tabId: tab.id,
                    x: Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8)),
                    y: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8))
                  })
                }}
                className={cx(
                  'group relative flex h-8 shrink-0 select-none items-center rounded-[10px] transition-all duration-150',
                  isActive
                    ? 'bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/8%),0_1px_1px_rgb(0_0_0/4%)]'
                    : 'text-muted hover:bg-panel/70 hover:text-ink',
                  draggingId === tab.id &&
                    'z-10 cursor-grabbing bg-panel text-ink shadow-[0_4px_12px_rgb(0_0_0/12%)] ring-1 ring-brand/30'
                )}
              >
                {editingId === tab.id ? (
                  <input
                    value={draftTitle}
                    onChange={(event) => setDraftTitle(event.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                      if (event.key === 'Enter') commitRename()
                      if (event.key === 'Escape') {
                        event.stopPropagation()
                        setEditingId(null)
                      }
                    }}
                    autoFocus
                    spellCheck={false}
                    className="mx-1 h-6 w-28 rounded-md border border-line bg-panel px-1.5 text-[12px] text-ink shadow-none outline-none focus:border-[var(--app-brand-focus)]"
                  />
                ) : (
                  <button
                    type="button"
                    role="tab"
                    aria-label={tab.title}
                    id={`workspace-tab-${tab.id}`}
                    aria-selected={isActive}
                    aria-controls={`workspace-panel-${tab.id}`}
                    tabIndex={isActive ? 0 : -1}
                    onPointerDown={(event) => beginTabDrag(event, tab.id)}
                    onClick={() => setActive(tab.id)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return
                      let next: number
                      if (event.key === 'ArrowRight') next = (tabIndex + 1) % tabs.length
                      else if (event.key === 'ArrowLeft') next = (tabIndex + tabs.length - 1) % tabs.length
                      else if (event.key === 'Home') next = 0
                      else if (event.key === 'End') next = tabs.length - 1
                      else return
                      event.preventDefault()
                      setActive(tabs[next].id)
                      tabListRef.current
                        ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                        [next]?.focus({ preventScroll: true })
                    }}
                    title={`${tab.title}${tab.pinned ? ' · 已固定' : ''} · 右键重命名`}
                    className="flex h-full items-center gap-1.5 pl-2.5 pr-1 text-[12px]"
                  >
                    <Icon size={13} className={isActive ? 'text-brand' : ''} />
                    <span className={cx('max-w-40 truncate', isActive && 'font-medium')}>
                      {tab.title}
                    </span>
                    {tab.kind === 'sql' &&
                      (tab.running ? (
                        <Loader2 size={12} className="animate-spin text-brand" />
                      ) : (
                        tab.sql.trim() !== (tab.lastSql ?? 'SELECT 1;').trim() && (
                          <span
                            title="有未执行的编辑"
                            aria-label="有未执行的编辑"
                            className="h-1.5 w-1.5 rounded-full bg-warn"
                          />
                        )
                      ))}
                  </button>
                )}
                {tab.pinned ? (
                  <span
                    title="标签已固定，右键可取消固定"
                    aria-label="标签已固定"
                    className="mr-1 grid h-6 w-6 shrink-0 place-items-center text-brand"
                  >
                    <Pin size={11} />
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => closeTab(tab.id)}
                    aria-label={`关闭标签：${tab.title}`}
                    title={`关闭 ${tab.title}`}
                    className={cx(
                      'mr-1 grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted transition-all hover:bg-panel-soft hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100',
                      isActive ? 'opacity-100' : 'opacity-0'
                    )}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            )
          })}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={restoreClosedTab}
            disabled={closedTabs.length === 0}
            aria-label="恢复最近关闭的标签"
            title="恢复最近关闭的标签 · Ctrl + Shift + T"
            className="icon-btn h-8 w-8 rounded-[10px]"
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            onClick={() => setAiCollapsed(false)}
            title="打开 AI 助手"
            aria-label="打开 AI 助手"
            className="icon-btn h-8 w-8 rounded-[10px]"
          >
            <Sparkles size={14} />
          </button>
          <button
            type="button"
            onClick={() => void handleExportAll()}
            disabled={exportable.length === 0}
            title="导出全部 SQL 结果（JSON）"
            aria-label="导出全部 SQL 结果"
            className="icon-btn h-8 w-8 rounded-[10px]"
          >
            <Download size={14} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {tabs.map((tab) => {
          const isActive = tab.id === activeId
          return (
            <div
              key={tab.id}
              role="tabpanel"
              id={`workspace-panel-${tab.id}`}
              aria-labelledby={`workspace-tab-${tab.id}`}
              className={isActive ? 'h-full' : 'hidden'}
            >
              {tab.kind === 'sql' && (isActive || visited.has(tab.id)) && (
                <SqlWorkspace tab={tab} active={isActive && view === 'workbench'} />
              )}
              {tab.kind === 'mongo' && <MongoWorkspace tab={tab} />}
              {tab.kind === 'redis' && <RedisWorkspace tab={tab} />}
              {tab.kind === 'ssh' && (
                <SshWorkspace tab={tab} active={isActive && view === 'workbench'} />
              )}
            </div>
          )
        })}
      </div>

      {menu && menuTab ? (
        <>
          <div
            className="fixed inset-0 z-[85]"
            onMouseDown={() => setMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault()
              setMenu(null)
            }}
          />
          <div
            role="menu"
            aria-label="标签操作"
            className="fixed z-[90] w-[168px] rounded-xl border border-line bg-panel p-1 text-[12px] text-ink shadow-[var(--app-shadow-pop)]"
            style={{ left: menu.x, top: menu.y }}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = menuTab
                setMenu(null)
                beginRename(target.id, target.title)
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-panel-soft"
            >
              <Pencil size={12} className="text-muted" />
              重命名
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setTabPinned(menuTab.id, !menuTab.pinned)
                setMenu(null)
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-panel-soft"
            >
              {menuTab.pinned ? (
                <PinOff size={12} className="text-muted" />
              ) : (
                <Pin size={12} className="text-muted" />
              )}
              <span className="flex-1">{menuTab.pinned ? '取消固定' : '固定标签'}</span>
              {!menuTab.pinned && <span className="text-[11px] text-muted">防误删</span>}
            </button>
          </div>
        </>
      ) : null}
    </div>
  )
}
