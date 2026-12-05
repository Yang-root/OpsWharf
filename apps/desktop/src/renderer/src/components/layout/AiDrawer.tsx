import { AiPanel } from '../ai/AiPanel'
import { useLayoutStore } from '../../stores/layout.store'

/** 右侧 AI 面板：停靠在布局内，不覆盖工作区工具按钮。 */
export function AiDrawer() {
  const setAiCollapsed = useLayoutStore((s) => s.setAiCollapsed)
  const aiWidth = useLayoutStore((s) => s.aiWidth)

  return (
    <aside
      className="flex shrink-0 animate-[drawer-in_180ms_ease-out] flex-col overflow-hidden border-l border-line bg-panel"
      style={{ width: aiWidth }}
    >
      <AiPanel onClose={() => setAiCollapsed(true)} />
    </aside>
  )
}
