import { Bell, BookOpen, CalendarClock, ClipboardCheck, ClipboardList, Command, HardDrive, LayoutDashboard, LayoutGrid, Library, Moon, Rocket, Settings2, ShieldAlert, Sparkles, Stethoscope, Sun, Terminal, TrendingUp } from 'lucide-react'
import { useAlertsStore } from '../../stores/alerts.store'
import { useLayoutStore } from '../../stores/layout.store'
import { useResolvedTheme, useSettingsStore } from '../../stores/settings.store'
import { useUiStore } from '../../stores/ui.store'

export function IconRail() {
  const view = useUiStore((s) => s.view)
  const setView = useUiStore((s) => s.setView)
  const openPalette = useUiStore((s) => s.openPalette)
  const aiCollapsed = useLayoutStore((s) => s.aiCollapsed)
  const toggleAi = useLayoutStore((s) => s.toggleAi)
  const toggleTheme = useSettingsStore((s) => s.toggleTheme)
  const resolved = useResolvedTheme()
  const unreadAlerts = useAlertsStore((s) => s.unreadCount)

  const navClass = (active: boolean): string =>
    `icon-btn relative h-9 w-9 rounded-[10px] ${
      active ? 'bg-brand-soft text-brand hover:bg-brand-soft hover:text-brand' : ''
    }`

  function renderIndicator(active: boolean) {
    if (!active) return null
    return <span className="absolute -left-2 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-r bg-brand" />
  }

  return (
    <nav className="flex w-[52px] shrink-0 flex-col items-center border-r border-line bg-panel pb-2 pt-3">
      <button
        type="button"
        onClick={() => setView('workbench')}
        data-tooltip="OpsWharf"
        aria-label="OpsWharf 工作台"
        className="mb-3 grid h-8 w-8 place-items-center rounded-[10px] bg-brand text-brand-ink shadow-sm transition-transform hover:scale-105"
      >
        <Terminal size={16} strokeWidth={2.2} />
      </button>

      <div className="flex flex-col items-center gap-1">
        <button
          type="button"
          onClick={() => setView('workbench')}
          data-tooltip="工作台"
          aria-label="工作台"
          className={navClass(view === 'workbench')}
        >
          {renderIndicator(view === 'workbench')}
          <LayoutDashboard size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('dashboard')}
          data-tooltip="仪表盘"
          aria-label="仪表盘"
          className={navClass(view === 'dashboard')}
        >
          {renderIndicator(view === 'dashboard')}
          <LayoutGrid size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('trends')}
          data-tooltip="趋势"
          aria-label="趋势"
          className={navClass(view === 'trends')}
        >
          {renderIndicator(view === 'trends')}
          <TrendingUp size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('inspection')}
          data-tooltip="巡检中心"
          aria-label="巡检中心"
          className={navClass(view === 'inspection')}
        >
          {renderIndicator(view === 'inspection')}
          <ClipboardCheck size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('handover')}
          data-tooltip="交接班"
          aria-label="交接班"
          className={navClass(view === 'handover')}
        >
          {renderIndicator(view === 'handover')}
          <ClipboardList size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('storage')}
          data-tooltip="存储治理"
          aria-label="存储治理"
          className={navClass(view === 'storage')}
        >
          {renderIndicator(view === 'storage')}
          <HardDrive size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('diagnosis')}
          data-tooltip="诊断剧本"
          aria-label="诊断剧本"
          className={navClass(view === 'diagnosis')}
        >
          {renderIndicator(view === 'diagnosis')}
          <Stethoscope size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('fault')}
          data-tooltip="故障处理"
          aria-label="故障处理"
          className={navClass(view === 'fault')}
        >
          {renderIndicator(view === 'fault')}
          <ShieldAlert size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('runbooks')}
          data-tooltip="处理手册"
          aria-label="处理手册"
          className={navClass(view === 'runbooks')}
        >
          {renderIndicator(view === 'runbooks')}
          <BookOpen size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('releases')}
          data-tooltip="发布中心"
          aria-label="发布中心"
          className={navClass(view === 'releases')}
        >
          {renderIndicator(view === 'releases')}
          <Rocket size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('knowledge')}
          data-tooltip="知识库"
          aria-label="知识库"
          className={navClass(view === 'knowledge')}
        >
          {renderIndicator(view === 'knowledge')}
          <Library size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('scheduled')}
          data-tooltip="定时任务"
          aria-label="定时任务"
          className={navClass(view === 'scheduled')}
        >
          {renderIndicator(view === 'scheduled')}
          <CalendarClock size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('alerts')}
          data-tooltip={unreadAlerts > 0 ? `告警与通知 · ${unreadAlerts} 条未读` : '告警与通知'}
          aria-label="告警与通知"
          className={navClass(view === 'alerts')}
        >
          {renderIndicator(view === 'alerts')}
          <Bell size={17} />
          {unreadAlerts > 0 && (
            <span className="absolute -right-0.5 -top-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-danger px-0.5 text-[12px] font-semibold leading-none text-white">
              {unreadAlerts > 99 ? '99+' : unreadAlerts}
            </span>
          )}
        </button>
        <div className="my-2 h-px w-6 bg-line" role="separator" />
        <button
          type="button"
          onClick={toggleAi}
          data-tooltip={aiCollapsed ? '打开 AI 助手' : '收起 AI 助手'}
          aria-label="AI 助手"
          aria-pressed={!aiCollapsed}
          className={`icon-btn relative h-9 w-9 rounded-[10px] ${!aiCollapsed ? "border border-brand/40 text-brand" : ""}`}
        >

          <Sparkles size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('settings')}
          data-tooltip="设置"
          aria-label="设置"
          className={navClass(view === 'settings')}
        >
          {renderIndicator(view === 'settings')}
          <Settings2 size={17} />
        </button>
      </div>

      <div className="mt-auto flex flex-col items-center gap-1">
        <button
          type="button"
          onClick={() => openPalette()}
          data-tooltip="命令面板 · Ctrl K"
          aria-label="命令面板"
          className="icon-btn h-9 w-9"
        >
          <Command size={16} />
        </button>
        <button
          type="button"
          onClick={() => toggleTheme(resolved)}
          data-tooltip={resolved === 'dark' ? '切换到浅色' : '切换到深色'}
          aria-label="切换主题"
          className="icon-btn h-9 w-9"
        >
          {resolved === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </div>
    </nav>
  )
}
