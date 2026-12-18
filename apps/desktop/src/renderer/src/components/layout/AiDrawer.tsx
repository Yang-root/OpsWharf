import { AiPanel } from '../ai/AiPanel'
import { useLayoutStore } from '../../stores/layout.store'

/** 右侧 AI 面板：BoardUI 风格浮动圆角卡片，停靠在布局内不覆盖工作区。 */
export function AiDrawer({ width }: { width: number }) {
  const setAiCollapsed = useLayoutStore((s) => s.setAiCollapsed)

  return (
    <aside
      className="flex shrink-0 animate-[drawer-in_220ms_cubic-bezier(0.22,1,0.36,1)] flex-col overflow-hidden rounded-[20px] border border-white/70 bg-panel shadow-[var(--app-shadow-sidebar)] dark:border-line"
      style={{ width }}
    >
      <AiPanel onClose={() => setAiCollapsed(true)} />
    </aside>
  )
}
