import { MaintenanceView } from './components/maintenance/MaintenanceView'
import { InsightsView } from './components/insights/InsightsView'
import { InfraView } from './components/infra/InfraView'
import { useEffect, useState } from 'react'
import { AiDrawer } from './components/layout/AiDrawer'
import { CommandPalette } from './components/layout/CommandPalette'
import { IconRail } from './components/layout/IconRail'
import { ResizeHandle } from './components/layout/ResizeHandle'
import { StatusBar } from './components/layout/StatusBar'
import { ConnectionTree } from './components/sidebar/ConnectionTree'
import { AlertsView } from './components/alerts/AlertsView'
import { DashboardView } from './components/dashboard/DashboardView'
import { TrendsView } from './components/trends/TrendsView'
import { DiagnosisView } from './components/diagnosis/DiagnosisView'
import { FaultView } from './components/fault/FaultView'
import { InspectionView } from './components/inspection/InspectionView'
import { HandoverView } from './components/handover/HandoverView'
import { StorageGovernanceView } from './components/storage/StorageGovernanceView'
import { ScheduledView } from './components/scheduled/ScheduledView'
import { RunbooksView } from './components/runbooks/RunbooksView'
import { ReleaseCenterView } from './components/releases/ReleaseCenterView'
import { KnowledgeBaseView } from './components/knowledge/KnowledgeBaseView'
import { SettingsView } from './components/settings/SettingsView'
import { WorkspaceArea } from './components/workspace/WorkspaceArea'
import { useAlertsStore } from './stores/alerts.store'
import { AI_MAX, AI_MIN, useLayoutStore } from './stores/layout.store'
import { applyAppearance, useResolvedTheme, useSettingsStore } from './stores/settings.store'
import { useUiStore } from './stores/ui.store'
import { Feedback } from './components/layout/Feedback'
import { useModalFocus } from './lib/use-modal-focus'
import { useStoreFeedback } from './lib/use-store-feedback'

export default function App() {
  useModalFocus()
  useStoreFeedback()
  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth)
  const setSidebarWidth = useLayoutStore((s) => s.setSidebarWidth)
  const aiCollapsed = useLayoutStore((s) => s.aiCollapsed)
  const setAiCollapsed = useLayoutStore((s) => s.setAiCollapsed)
  const aiWidth = useLayoutStore((s) => s.aiWidth)
  const setAiWidth = useLayoutStore((s) => s.setAiWidth)

  const view = useUiStore((s) => s.view)
  const paletteOpen = useUiStore((s) => s.paletteOpen)
  const togglePalette = useUiStore((s) => s.togglePalette)

  const loadAlerts = useAlertsStore((s) => s.load)
  const subscribeAlerts = useAlertsStore((s) => s.subscribe)

  const theme = useSettingsStore((s) => s.theme)
  const accent = useSettingsStore((s) => s.accent)
  const resolved = useResolvedTheme()

  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)

  useEffect(() => {
    const onResize = (): void => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // 开启 AI 后，窄窗口隐藏连接栏，把宽度让给工作区，避免工具按钮被挤压
  const showExplorer = aiCollapsed || viewportWidth >= 1260

  useEffect(() => {
    applyAppearance(theme, accent)
  }, [theme, accent, resolved])

  useEffect(() => {
    void loadAlerts()
    return subscribeAlerts()
  }, [loadAlerts, subscribeAlerts])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (document.querySelector('[aria-modal="true"]') && !useUiStore.getState().paletteOpen) return
        togglePalette()
        return
      }

      if (event.key !== 'Escape') return
      if (useUiStore.getState().paletteOpen) return
      if (document.querySelector('.dialog-backdrop, [aria-modal="true"]')) return

      const target = event.target as HTMLElement | null
      const typing =
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (typing) return

      if (!useLayoutStore.getState().aiCollapsed) setAiCollapsed(true)
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [togglePalette, setAiCollapsed])

  return (
    <div className="flex h-full bg-canvas text-ink">
      <IconRail />

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
          <div className={`min-w-0 flex-1 ${view === 'workbench' ? 'flex' : 'hidden'}`}>
                  <aside
                    className={showExplorer ? 'shrink-0 border-r border-line bg-panel' : 'hidden'}
                    style={{ width: sidebarWidth }}
                  >
                    <ConnectionTree />
                  </aside>
                  {showExplorer && <ResizeHandle
                    label="连接栏宽度"
                    value={sidebarWidth}
                    min={240}
                    max={360}
                    onDrag={(dx) => setSidebarWidth(useLayoutStore.getState().sidebarWidth + dx)}
                    onReset={() => setSidebarWidth(268)}
                  />}
              <main className="min-w-0 flex-1 bg-canvas">
                <WorkspaceArea />
              </main>
          </div>
          {view !== 'workbench' && (
            <main className="min-w-0 flex-1 overflow-y-auto bg-canvas">
              {view === 'settings' ? (
                <SettingsView />
              ) : view === 'dashboard' ? (
                <DashboardView />
              ) : view === 'trends' ? (
                <TrendsView />
              ) : view === 'scheduled' ? (
                <ScheduledView />
              ) : view === 'alerts' ? (
                <AlertsView />
              ) : view === 'diagnosis' ? (
                <DiagnosisView />
              ) : view === 'fault' ? (
                <FaultView />
              ) : view === 'runbooks' ? (
                <RunbooksView />
              ) : view === 'releases' ? (
                <ReleaseCenterView />
              ) : view === 'infra' ? (
                <InfraView />
              ) : view === 'insights' ? (
                <InsightsView />
              ) : view === 'maintenance' ? (
                <MaintenanceView />
              ) : view === 'knowledge' ? (
                <KnowledgeBaseView />
              ) : view === 'handover' ? (
                <HandoverView />
              ) : view === 'storage' ? (
                <StorageGovernanceView />
              ) : (
                <InspectionView />
              )}
            </main>
          )}

          {!aiCollapsed && (
            <>
              <ResizeHandle
                label="AI 面板宽度"
                value={aiWidth}
                min={AI_MIN}
                max={AI_MAX}
                reverse
                onDrag={(dx) => setAiWidth(useLayoutStore.getState().aiWidth - dx)}
                onReset={() => setAiWidth(420)}
              />
              <AiDrawer />
            </>
          )}
        </div>

        <StatusBar />
      </div>

      {paletteOpen && <CommandPalette />}
      <Feedback />
    </div>
  )
}
