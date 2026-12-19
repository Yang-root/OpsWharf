import { Layers, Plus, Rocket, Snowflake, Ticket, Webhook } from 'lucide-react'
import type { ReleaseApplication } from '@shared/api'
import { ENV_LABEL } from './releaseUtils'

interface ReleaseApplicationListProps {
  apps: ReleaseApplication[]
  selectedId: string | null
  draftOpen: boolean
  busy: string | null
  onSelect: (id: string) => void
  onNew: () => void
  onOpenTickets: () => void
  onOpenBatch: () => void
  onOpenFreeze: () => void
  onOpenWebhook: () => void
}

export function ReleaseApplicationList({
  apps,
  selectedId,
  draftOpen,
  busy,
  onSelect,
  onNew,
  onOpenTickets,
  onOpenBatch,
  onOpenFreeze,
  onOpenWebhook
}: ReleaseApplicationListProps) {
  return (
    <aside className="flex w-[280px] shrink-0 flex-col overflow-hidden rounded-[20px] border border-line bg-panel shadow-[var(--app-shadow-card)]">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
        <span className="brand-tile h-7 w-7 rounded-lg">
          <Rocket size={14} />
        </span>
        <span className="text-[14px] font-semibold tracking-[-0.01em] text-ink">发布中心</span>
        <span className="rounded-md bg-panel-soft px-1.5 text-[11px] font-semibold leading-5 text-muted">
          {apps.length}
        </span>
        <button
          type="button"
          onClick={onNew}
          className="btn btn-secondary ml-auto h-7 px-2.5 text-[12px]"
        >
          <Plus size={12} />
          新建
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {apps.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            className={`mb-0.5 w-full rounded-xl border px-3 py-2.5 text-left transition-all duration-200 ${
              item.id === selectedId && !draftOpen
                ? 'border-transparent bg-brand-soft text-ink shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--app-brand)_16%,transparent)]'
                : 'border-transparent hover:bg-panel-soft'
            }`}
          >
            <span className="flex items-center gap-1.5 text-[13px] font-medium">
              {item.name}
              <span className="rounded-md bg-panel-soft px-1 text-[11px] font-normal text-muted">
                {ENV_LABEL[item.env]}
              </span>
            </span>
            <span className="mt-0.5 block text-[11px] text-muted">{item.project}</span>
          </button>
        ))}
        {apps.length === 0 && <p className="p-3 text-[12px] text-muted">暂无发布应用</p>}
      </div>
      <div className="flex shrink-0 flex-col gap-1 border-t border-line p-2">
        <div className="flex gap-1">
          <button
            type="button"
            onClick={onOpenTickets}
            disabled={busy !== null}
            className="btn btn-ghost h-7 flex-1 justify-center px-2 text-[11px]"
          >
            <Ticket size={11} />
            工单
          </button>
          <button
            type="button"
            onClick={onOpenBatch}
            disabled={busy !== null}
            className="btn btn-ghost h-7 flex-1 justify-center px-2 text-[11px]"
          >
            <Layers size={11} />
            批量发布
          </button>
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            onClick={onOpenFreeze}
            disabled={busy !== null}
            className="btn btn-ghost h-7 flex-1 justify-center px-2 text-[11px]"
          >
            <Snowflake size={11} />
            冻结窗口
          </button>
          <button
            type="button"
            onClick={onOpenWebhook}
            disabled={busy !== null}
            className="btn btn-ghost h-7 flex-1 justify-center px-2 text-[11px]"
          >
            <Webhook size={11} />
            CI/CD
          </button>
        </div>
      </div>
    </aside>
  )
}
