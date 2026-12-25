import {
  BellPlus,
  CalendarClock,
  Info,
  Loader2,
  RefreshCw,
  Sparkles,
  Square
} from 'lucide-react'
import type { ConnectionSummary, ServerHealthSnapshot } from '@shared/api'
import { Select, type SelectOption } from '../ui/Select'
import { SegmentedControl, type SegmentedOption } from '../ui/SegmentedControl'
import { Tooltip, TooltipTrigger } from '../ui/Tooltip'
import { Button as AriaButton } from 'react-aria-components'
import type { ServerHealthIntervalMs } from '../../stores/server-health.store'
import { envChipClass, formatClock, formatEnvLabel } from './format'

const INTERVAL_OPTIONS: SegmentedOption[] = [
  { id: '0', label: '关闭' },
  { id: '5000', label: '5s' },
  { id: '10000', label: '10s' },
  { id: '30000', label: '30s' }
]

interface ServerHealthToolbarProps {
  sshConnections: ConnectionSummary[]
  selectedConnection: ConnectionSummary | null
  intervalMs: ServerHealthIntervalMs
  loading: boolean
  pausedReason: 'hidden' | 'failures' | null
  snapshot: ServerHealthSnapshot | null
  onSelectHost: (id: string) => void
  onRefresh: () => void
  onCancel: () => void
  onIntervalChange: (ms: ServerHealthIntervalMs) => void
  onAskAgent: () => void
  onCreateScheduled: () => void
  onCreateAlert: () => void
}

function statusChipMeta(
  loading: boolean,
  pausedReason: 'hidden' | 'failures' | null,
  snapshot: ServerHealthSnapshot | null
): { label: string; className: string } {
  if (loading) return { label: '采集中', className: 'chip-info' }
  if (pausedReason === 'failures') return { label: '已暂停（连续失败）', className: 'chip-danger' }
  if (pausedReason === 'hidden') return { label: '已暂停（页面隐藏）', className: 'chip-info' }
  if (!snapshot) return { label: '未采集', className: '' }
  switch (snapshot.overallStatus) {
    case 'healthy':
      return { label: '正常', className: 'chip-success' }
    case 'degraded':
      return { label: '部分降级', className: 'chip-warn' }
    case 'warning':
      return { label: '存在告警项', className: 'chip-warn' }
    case 'critical':
      return { label: '严重异常', className: 'chip-danger' }
    default:
      return { label: '采集失败', className: 'chip-danger' }
  }
}

export function ServerHealthToolbar({
  sshConnections,
  selectedConnection,
  intervalMs,
  loading,
  pausedReason,
  snapshot,
  onSelectHost,
  onRefresh,
  onCancel,
  onIntervalChange,
  onAskAgent,
  onCreateScheduled,
  onCreateAlert
}: ServerHealthToolbarProps) {
  const hostOptions: SelectOption[] = sshConnections.map((conn) => ({
    id: conn.id,
    textValue: `${conn.name} ${formatEnvLabel(conn.env)} ${conn.host}:${conn.port}`,
    label: (
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={`chip shrink-0 ${envChipClass(conn.env)}`}>
          {formatEnvLabel(conn.env)}
        </span>
        <span className="min-w-0 flex-1 truncate">{conn.name}</span>
        <span className="shrink-0 font-mono text-[11px] text-muted">
          {conn.host}:{conn.port}
        </span>
      </span>
    )
  }))

  const badge = statusChipMeta(loading, pausedReason, snapshot)
  const missingCount = snapshot?.missing.length ?? 0

  return (
    <section
      aria-label="服务器监测工具栏"
      className="card min-w-0 overflow-hidden p-4"
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[180px] flex-1 max-w-[360px]">
          <Select
            aria-label="选择已授权 SSH 主机"
            placeholder={sshConnections.length > 0 ? '选择 SSH 主机…' : '暂无 SSH 连接'}
            value={selectedConnection?.id ?? ''}
            onChange={onSelectHost}
            options={hostOptions}
            disabled={sshConnections.length === 0}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {loading ? (
            <button
              type="button"
              onClick={onCancel}
              className="btn btn-secondary h-8 px-3 text-[12px]"
            >
              <Square size={12} />
              取消采集
            </button>
          ) : (
            <button
              type="button"
              onClick={onRefresh}
              disabled={!selectedConnection}
              className="btn btn-primary h-8 px-3 text-[12px]"
            >
              <RefreshCw size={13} />
              立即刷新
            </button>
          )}

          <div className="flex items-center gap-1.5">
            <span className="text-[12px] text-muted">自动刷新</span>
            <SegmentedControl
              aria-label="自动刷新间隔"
              size="sm"
              value={String(intervalMs)}
              onChange={(val) => onIntervalChange(Number(val) as ServerHealthIntervalMs)}
              options={INTERVAL_OPTIONS}
            />
          </div>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onAskAgent}
            disabled={!snapshot || !selectedConnection}
            className="btn btn-secondary h-8 px-3 text-[12px]"
          >
            <Sparkles size={13} className="text-brand" />
            让 Agent 分析
          </button>
          <button
            type="button"
            onClick={onCreateScheduled}
            disabled={!selectedConnection}
            className="btn btn-secondary h-8 px-3 text-[12px]"
          >
            <CalendarClock size={13} />
            创建定时巡检
          </button>
          <button
            type="button"
            onClick={onCreateAlert}
            disabled={!selectedConnection}
            className="btn btn-secondary h-8 px-3 text-[12px]"
          >
            <BellPlus size={13} />
            设置告警阈值
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2.5 text-[12px] text-muted">
        <span className={`chip shrink-0 ${badge.className}`}>
          {loading && <Loader2 size={11} className="mr-1 animate-spin" />}
          {badge.label}
        </span>
        {selectedConnection && (
          <span className="font-mono text-[11.5px] text-ink/80">
            {selectedConnection.host}:{selectedConnection.port}
          </span>
        )}
        <span className="tabular-nums">
          最近更新：{formatClock(snapshot?.collectedAt)}
        </span>
        {snapshot && (
          <span className="tabular-nums">耗时 {snapshot.durationMs} ms</span>
        )}
        {snapshot && !snapshot.pythonAvailable && (
          <span className="chip chip-warn">无 Python 3 · 基础指标降级</span>
        )}
        {missingCount > 0 && (
          <TooltipTrigger>
            <AriaButton
              aria-label="查看采集缺失项说明"
              className="chip chip-warn cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
            >
              <Info size={11} className="mr-1" />
              {missingCount} 项受限/缺失
            </AriaButton>
            <Tooltip placement="bottom">
              <div className="max-w-[320px] space-y-1 text-left">
                {snapshot?.missing.slice(0, 6).map((item, idx) => (
                  <div key={`${item.section}-${item.item}-${idx}`}>
                    [{item.section}/{item.item}] {item.reason}
                  </div>
                ))}
              </div>
            </Tooltip>
          </TooltipTrigger>
        )}
        <span className="ml-auto text-[11px] text-muted/85">
          全只读采集 · 零凭据展示 · 仅本地内存保留 30 分钟趋势
        </span>
      </div>
    </section>
  )
}
