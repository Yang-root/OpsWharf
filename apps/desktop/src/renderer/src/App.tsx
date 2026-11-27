import { AiPanel } from './components/ai/AiPanel'
import { ResizeHandle } from './components/layout/ResizeHandle'
import { StatusBar } from './components/layout/StatusBar'
import { TopBar } from './components/layout/TopBar'
import { ConnectionTree } from './components/sidebar/ConnectionTree'
import { WorkspaceArea } from './components/workspace/WorkspaceArea'
import { useLayoutStore } from './stores/layout.store'

export default function App() {
  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth)
  const aiWidth = useLayoutStore((s) => s.aiWidth)
  const aiCollapsed = useLayoutStore((s) => s.aiCollapsed)
  const setSidebarWidth = useLayoutStore((s) => s.setSidebarWidth)
  const setAiWidth = useLayoutStore((s) => s.setAiWidth)

  return (
    <div className="flex h-full flex-col bg-canvas text-ink">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <aside className="shrink-0 border-r border-line bg-panel" style={{ width: sidebarWidth }}>
          <ConnectionTree />
        </aside>
        <ResizeHandle onDrag={(dx) => setSidebarWidth(sidebarWidth + dx)} />
        <main className="min-w-0 flex-1 bg-canvas">
          <WorkspaceArea />
        </main>
        {!aiCollapsed && (
          <>
            <ResizeHandle onDrag={(dx) => setAiWidth(aiWidth - dx)} />
            <aside className="shrink-0 border-l border-line bg-panel" style={{ width: aiWidth }}>
              <AiPanel />
            </aside>
          </>
        )}
      </div>
      <StatusBar />
    </div>
  )
}
