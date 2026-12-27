import { useEffect, useState } from 'react'
import { ChevronDown, ShieldCheck, X } from 'lucide-react'
import { Button as AriaButton } from 'react-aria-components'
import type { SessionApprovalGrantView } from '@shared/api'
import { APPROVAL_RISK_LABELS } from '../../../../shared/contracts/approval'
import { cx } from '../../lib/cx'

export function formatGrantRemainingMinutes(expiresAt: number, now = Date.now()): string {
  const diffMs = Math.max(0, expiresAt - now)
  if (diffMs === 0) return '已到期'
  if (diffMs < 60_000) return '剩余 <1 分钟'
  return `剩余 ${Math.ceil(diffMs / 60_000)} 分钟`
}

interface SessionApprovalGrantsBarProps {
  grants: SessionApprovalGrantView[]
  onRevoke: (grantId: string) => void | Promise<void>
  onRevokeAll: () => void | Promise<void>
}

/**
 * 当前任务活跃「本次对话允许」授权管理条：
 * 展示 hitCount/maxHits 与剩余分钟，支持单项或全部一键撤销。
 */
export function SessionApprovalGrantsBar({
  grants,
  onRevoke,
  onRevokeAll
}: SessionApprovalGrantsBarProps) {
  const [expanded, setExpanded] = useState(false)
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    if (grants.length === 0) return
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [grants.length])

  if (grants.length === 0) return null

  return (
    <div
      data-session-grants-bar
      className="mx-3 mt-2 shrink-0 rounded-2xl border border-line bg-panel-soft px-3 py-2 text-[12px] text-ink shadow-[var(--app-shadow-card)]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-ink"
        >
          <ShieldCheck size={13} className="shrink-0 text-success" aria-hidden />
          <span className="truncate">
            当前任务已临时授权 {grants.length} 项（低/中风险可逆）
          </span>
          <ChevronDown
            size={12}
            className={cx('shrink-0 text-muted transition-transform', expanded && 'rotate-180')}
          />
        </button>
        <AriaButton
          onPress={() => void onRevokeAll()}
          className="btn btn-ghost h-6 shrink-0 px-2 text-[11.5px] text-danger"
        >
          全部撤销
        </AriaButton>
      </div>

      {expanded && (
        <ul className="mt-2 space-y-1.5 border-t border-line/70 pt-2">
          {grants.map((grant) => (
            <li
              key={grant.grantId}
              className="flex flex-wrap items-center gap-1.5 rounded-xl bg-panel px-2.5 py-1.5 text-[11.5px]"
            >
              <span className="font-medium text-ink">{grant.connectionName}</span>
              <span className="chip">{grant.categoryLabel}</span>
              <span className="chip chip-info">{APPROVAL_RISK_LABELS[grant.maxRisk]}</span>
              <span className="font-mono text-muted">
                已用 {grant.hitCount}/{grant.maxHits} 次
              </span>
              <span className="text-muted">
                · {formatGrantRemainingMinutes(grant.expiresAt, now)}
              </span>
              <AriaButton
                aria-label={`撤销 ${grant.connectionName} ${grant.categoryLabel} 临时授权`}
                onPress={() => void onRevoke(grant.grantId)}
                className="btn btn-ghost ml-auto h-6 gap-0.5 px-1.5 text-[11px] text-danger"
              >
                <X size={11} aria-hidden />
                撤销
              </AriaButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
