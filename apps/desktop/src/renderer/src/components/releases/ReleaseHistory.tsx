import { CheckCircle2, History, Loader2, XCircle } from 'lucide-react'
import type { ReleaseRecord } from '@shared/api'
import { ReleaseObservation } from './ReleaseObservation'
import { ReleaseRollbackAction } from './ReleaseRollback'
import { durationText, formatTime } from './releaseUtils'

function statusIcon(status: ReleaseRecord['status']) {
  if (status === 'succeeded') return <CheckCircle2 size={13} className="text-success" />
  if (status === 'failed') return <XCircle size={13} className="text-danger" />
  return <Loader2 size={13} className="animate-spin text-brand" />
}

interface ReleaseHistoryProps {
  releases: ReleaseRecord[]
  busy: string | null
  onPrepareRollback: () => void
}

export function ReleaseHistory({ releases, busy, onPrepareRollback }: ReleaseHistoryProps) {
  return (
    <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4">
      <div className="mb-2 flex items-center gap-2">
        <History size={13} className="text-brand" />
        <span className="text-[12px] font-medium text-ink">发布历史</span>
        <span className="text-[11px] text-muted">{releases.length}</span>
        <ReleaseRollbackAction busy={busy} onPrepare={onPrepareRollback} />
      </div>
      {releases.length === 0 ? (
        <p className="text-[12px] text-muted">暂无发布记录</p>
      ) : (
        <div className="space-y-1">
          {releases.map((item) => (
            <div key={item.id} className="flex items-center gap-2 text-[12px]">
              <span className="flex w-4 shrink-0 justify-center">
                {statusIcon(item.status)}
              </span>
              <span className="w-24 shrink-0 truncate">{item.imageTag}</span>
              <span className="text-muted">v{item.deployVersion}</span>
              <span
                className={item.status === 'failed' ? 'text-danger' : 'text-muted'}
              >
                {item.message}
              </span>
              {item.rollbackOf && (
                <span className="rounded bg-canvas px-1 text-[11px] text-muted">回滚</span>
              )}
              {item.promotionOf && (
                <span className="rounded bg-brand-soft px-1 text-[11px] text-brand">
                  晋升
                </span>
              )}
              {item.autoRollback && (
                <span className="rounded bg-warn/10 px-1 text-[11px] text-warn">
                  自动回滚
                </span>
              )}
              {item.trigger === 'webhook' && (
                <span className="rounded bg-canvas px-1 text-[11px] text-muted">
                  Webhook
                </span>
              )}
              {item.trigger === 'agent' && (
                <span className="rounded bg-canvas px-1 text-[11px] text-muted">
                  Agent
                </span>
              )}
              {item.projectRunId && <span className="chip shrink-0" title={item.projectRunId}>流水线 {item.projectRunId.slice(0,8)}</span>}
              {item.planId && (
                <span className="rounded bg-brand-soft px-1 text-[11px] text-brand">
                  批次 {item.planBatchIndex ?? '-'}
                </span>
              )}
              {item.ticketId && (
                <span className="rounded bg-canvas px-1 text-[11px] text-muted">
                  工单
                </span>
              )}
              {item.imageDigests.length > 0 && (
                <span
                  className="rounded bg-success/10 px-1 text-[11px] text-success"
                  title={item.imageDigests
                    .map((digest) => `${digest.image} ${digest.digest}`)
                    .join('\n')}
                >
                  digest
                </span>
              )}
              {item.precheck && (
                <span
                  className={
                    item.precheck.gate === 'allow'
                      ? 'rounded bg-success/10 px-1 text-[11px] text-success'
                      : item.precheck.gate === 'stop'
                        ? 'rounded bg-danger/10 px-1 text-[11px] text-danger'
                        : 'rounded bg-warn/10 px-1 text-[11px] text-warn'
                  }
                  title={item.precheck.items
                    .map((entry) => `${entry.label}：${entry.detail}`)
                    .join('\n')}
                >
                  {item.precheck.gate === 'allow'
                    ? '检查通过'
                    : item.precheck.gate === 'stop'
                      ? '检查停止'
                      : '检查待确认'}
                </span>
              )}
              {item.observation && (
                <ReleaseObservation observation={item.observation} />
              )}
              <span className="ml-auto shrink-0 text-[11px] text-muted">
                {formatTime(item.startedAt)} · {durationText(item.startedAt, item.finishedAt)}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
