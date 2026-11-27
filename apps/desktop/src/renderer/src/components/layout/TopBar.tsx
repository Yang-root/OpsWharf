import { Search } from 'lucide-react'
import { useLayoutStore } from '../../stores/layout.store'

export function TopBar() {
  const aiCollapsed = useLayoutStore((s) => s.aiCollapsed)
  const toggleAi = useLayoutStore((s) => s.toggleAi)

  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
      <div className="flex items-center gap-2">
        <div className="grid h-6 w-6 place-items-center rounded-md bg-brand/15 text-[11px] font-semibold text-brand">
          OA
        </div>
        <span className="text-[13px] font-medium">Ops Agent</span>
      </div>

      <div className="ml-2 min-w-0 flex-1">
        <div className="flex h-7 max-w-md items-center gap-2 rounded-md border border-line bg-canvas px-2 text-[12px] text-muted">
          <Search size={13} />
          <span className="truncate">搜索连接、库表或主机…</span>
        </div>
      </div>

      <span className="rounded-full border border-brand/30 bg-brand/10 px-2 py-0.5 text-[11px] text-brand">
        只读模式
      </span>

      <button
        type="button"
        onClick={toggleAi}
        className="rounded-md border border-line px-2 py-1 text-[11px] text-muted transition-colors hover:border-brand/40 hover:text-ink"
      >
        {aiCollapsed ? '展开 AI' : '收起 AI'}
      </button>
    </header>
  )
}
