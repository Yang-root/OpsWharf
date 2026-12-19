import {
  CheckCircle2,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  XCircle
} from 'lucide-react'
import type {
  Environment,
  ReleaseApplication,
  ReleaseBatchPreview,
  ReleaseBatchRecord,
  ReleaseTicket
} from '@shared/api'
import { ENV_LABEL, ENV_ORDER } from './releaseUtils'

interface ReleaseBatchPanelProps {
  apps: ReleaseApplication[]
  tickets: ReleaseTicket[]
  busy: string | null
  name: string
  env: Environment
  selected: Record<string, boolean>
  tags: Record<string, string>
  appTickets: Record<string, string>
  mode: 'count' | 'percent'
  count: string
  percent: string
  intervalSec: string
  stopOnFailure: boolean
  preview: ReleaseBatchPreview | null
  plan: ReleaseBatchRecord | null
  confirmNames: Record<string, string>
  onClose: () => void
  onNameChange: (value: string) => void
  onEnvChange: (value: Environment) => void
  onToggleApp: (app: ReleaseApplication) => void
  onTagChange: (appId: string, value: string) => void
  onTicketChange: (appId: string, value: string) => void
  onModeChange: (value: 'count' | 'percent') => void
  onCountChange: (value: string) => void
  onPercentChange: (value: string) => void
  onIntervalSecChange: (value: string) => void
  onStopOnFailureChange: (value: boolean) => void
  onConfirmNameChange: (appId: string, value: string) => void
  onPrepare: () => void
  onExecute: () => void
  onCancelPreview: () => void
  onRefreshPlan: () => void
}

export function ReleaseBatchPanel({
  apps,
  tickets,
  busy,
  name,
  env,
  selected,
  tags,
  appTickets,
  mode,
  count,
  percent,
  intervalSec,
  stopOnFailure,
  preview,
  plan,
  confirmNames,
  onClose,
  onNameChange,
  onEnvChange,
  onToggleApp,
  onTagChange,
  onTicketChange,
  onModeChange,
  onCountChange,
  onPercentChange,
  onIntervalSecChange,
  onStopOnFailureChange,
  onConfirmNameChange,
  onPrepare,
  onExecute,
  onCancelPreview,
  onRefreshPlan
}: ReleaseBatchPanelProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <div className="max-h-[85vh] w-[860px] overflow-auto rounded-[28px] border border-line bg-panel p-4 shadow-[var(--app-shadow-pop)]">
        <div className="flex items-center gap-2">
          <Layers size={14} className="text-brand" />
          <h2 className="text-[13px] font-semibold text-ink">批量/灰度发布</h2>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
          >
            关闭
          </button>
        </div>
        <p className="mt-1 text-[11px] text-muted">
          只允许同一环境的应用；按批次顺序逐个发布，失败时默认停止后续批次。每项仍复用单应用
          预检、冻结窗口、工单、生产连接名确认与自动回滚。
        </p>

        {!plan && (
          <>
            <div className="mt-3 grid grid-cols-[100px_1fr] items-start gap-x-3 gap-y-2 text-[12px]">
              <span className="pt-1 text-muted">计划名称</span>
              <input
                value={name}
                onChange={(event) => onNameChange(event.target.value)}
                className="h-7 w-64 rounded border border-line bg-panel px-2"
                aria-label="批量计划名称"
              />
              <span className="pt-1 text-muted">环境</span>
              <select
                value={env}
                onChange={(event) => onEnvChange(event.target.value as Environment)}
                className="h-7 w-32 rounded border border-line bg-panel px-2"
                aria-label="批量环境"
              >
                {ENV_ORDER.map((item) => (
                  <option key={item} value={item}>
                    {ENV_LABEL[item]}
                  </option>
                ))}
              </select>
              <span className="pt-1 text-muted">应用</span>
              <div className="max-h-44 space-y-1 overflow-auto rounded border border-line bg-canvas p-2">
                {apps.filter((item) => item.env === env).length === 0 && (
                  <p className="text-[11px] text-muted">该环境暂无发布应用</p>
                )}
                {apps
                  .filter((item) => item.env === env)
                  .map((item) => (
                    <div key={item.id} className="flex items-center gap-2">
                      <label className="flex w-40 shrink-0 items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={selected[item.id] === true}
                          onChange={() => onToggleApp(item)}
                          aria-label={`选择应用 ${item.name}`}
                        />
                        <span className="truncate">{item.name}</span>
                      </label>
                      <input
                        value={tags[item.id] ?? ''}
                        onChange={(event) => onTagChange(item.id, event.target.value)}
                        placeholder="镜像 tag"
                        className="h-6 w-36 rounded border border-line bg-panel px-2 text-[11px]"
                        aria-label={`${item.name} 镜像 tag`}
                      />
                      {env === 'prod' && selected[item.id] && (
                        <select
                          value={appTickets[item.id] ?? ''}
                          onChange={(event) => onTicketChange(item.id, event.target.value)}
                          className="h-6 min-w-0 flex-1 rounded border border-line bg-panel px-2 text-[11px]"
                          aria-label={`${item.name} 审批工单`}
                        >
                          <option value="">选择已通过工单</option>
                          {tickets
                            .filter(
                              (ticket) =>
                                ticket.applicationId === item.id &&
                                ticket.status === 'approved'
                            )
                            .map((ticket) => (
                              <option key={ticket.id} value={ticket.id}>
                                {ticket.imageTag}
                              </option>
                            ))}
                        </select>
                      )}
                      {item.verifyImages && (
                        <ShieldCheck size={11} className="shrink-0 text-success" />
                      )}
                    </div>
                  ))}
              </div>
              <span className="pt-1 text-muted">分批方式</span>
              <div className="flex items-center gap-2">
                <select
                  value={mode}
                  onChange={(event) =>
                    onModeChange(event.target.value === 'percent' ? 'percent' : 'count')
                  }
                  className="h-7 w-24 rounded border border-line bg-panel px-2"
                  aria-label="分批方式"
                >
                  <option value="count">按批次</option>
                  <option value="percent">按百分比</option>
                </select>
                {mode === 'count' ? (
                  <>
                    <span className="text-muted">批次数</span>
                    <input
                      value={count}
                      onChange={(event) => onCountChange(event.target.value)}
                      className="h-7 w-16 rounded border border-line bg-panel px-2"
                      aria-label="批次数"
                    />
                  </>
                ) : (
                  <>
                    <span className="text-muted">每批占比</span>
                    <input
                      value={percent}
                      onChange={(event) => onPercentChange(event.target.value)}
                      className="h-7 w-16 rounded border border-line bg-panel px-2"
                      aria-label="批次百分比"
                    />
                    <span className="text-muted">%</span>
                  </>
                )}
                <span className="ml-2 text-muted">批次间隔</span>
                <input
                  value={intervalSec}
                  onChange={(event) => onIntervalSecChange(event.target.value)}
                  className="h-7 w-20 rounded border border-line bg-panel px-2"
                  aria-label="批次间隔秒"
                />
                <span className="text-muted">秒</span>
              </div>
              <span className="pt-1 text-muted">失败策略</span>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={stopOnFailure}
                  onChange={(event) => onStopOnFailureChange(event.target.checked)}
                  aria-label="失败停止后续批次"
                />
                <span>失败后停止后续批次（关闭则继续执行，最终标记失败）</span>
              </label>
            </div>

            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={onPrepare}
                disabled={busy !== null}
                className="btn btn-primary h-7 px-3 text-[12px]"
              >
                {busy === 'batch-preview' ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Search size={12} />
                )}
                预检计划
              </button>
              <span className="text-[11px] text-muted">
                预检结果 60 秒内有效；执行时每项重新预检。
              </span>
            </div>
          </>
        )}

        {preview && (
          <div className="mt-3 rounded border border-brand/30 bg-brand-soft/40 p-3">
            <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
              <Layers size={13} className="text-brand" />
              批量预览 · {preview.name}
              <span className="text-[11px] font-normal text-muted">
                {ENV_LABEL[preview.env]} · {preview.items.length} 个应用 ·{' '}
                {preview.batches.length} 个批次
              </span>
              <span className="ml-auto text-[11px] font-normal text-muted">
                {new Date(preview.expiresAt).toLocaleTimeString()} 过期
              </span>
            </div>
            <div className="mt-2 space-y-1.5">
              {preview.batches.map((group) => (
                <div key={group.index} className="rounded border border-line bg-panel px-2 py-1.5">
                  <div className="text-[11px] font-medium text-muted">批次 {group.index}</div>
                  <div className="mt-1 space-y-1">
                    {group.itemIndexes.map((index) => {
                      const item = preview.items[index]
                      if (!item) return null
                      return (
                        <div key={item.applicationId} className="flex items-center gap-2 text-[12px]">
                          <span className="w-32 shrink-0 truncate">{item.applicationName}</span>
                          <span className="w-28 shrink-0 truncate font-mono">
                            {item.imageTag}
                          </span>
                          <span className="text-muted">
                            {item.connectionName} · {item.project}
                          </span>
                          {item.ticketId && (
                            <span className="rounded bg-canvas px-1 text-[11px] text-muted">
                              工单 {item.ticketId.slice(0, 8)}
                            </span>
                          )}
                          {item.env === 'prod' && (
                            <input
                              value={confirmNames[item.applicationId] ?? ''}
                              onChange={(event) =>
                                onConfirmNameChange(item.applicationId, event.target.value)
                              }
                              placeholder={`输入连接名 ${item.connectionName}`}
                              className="ml-auto h-6 w-48 rounded border border-line bg-panel px-2 text-[11px]"
                              aria-label={`${item.applicationName} 生产连接名确认`}
                            />
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={onExecute}
                disabled={busy !== null}
                className="btn btn-primary h-7 px-3 text-[12px]"
              >
                {busy === 'batch-execute' ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Play size={12} />
                )}
                确认执行
              </button>
              <button
                type="button"
                onClick={onCancelPreview}
                className="btn btn-ghost h-7 px-2 text-[12px]"
              >
                取消预览
              </button>
              <span className="text-[11px] text-muted">
                批次间隔 {Math.round(preview.intervalMs / 1000)} 秒
                {preview.stopOnFailure ? ' · 失败停止后续批次' : ' · 失败继续'}
              </span>
            </div>
          </div>
        )}

        {plan && (
          <div className="mt-3 rounded border border-line bg-canvas p-3">
            <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
              {plan.status === 'succeeded' ? (
                <CheckCircle2 size={13} className="text-success" />
              ) : plan.status === 'failed' ? (
                <XCircle size={13} className="text-danger" />
              ) : (
                <Loader2 size={13} className="animate-spin text-brand" />
              )}
              计划执行 · {plan.name}
              <span className="text-[11px] font-normal text-muted">{plan.message}</span>
              <button
                type="button"
                onClick={onRefreshPlan}
                className="btn btn-ghost ml-auto h-6 px-2 text-[11px]"
              >
                <RefreshCw size={11} />
                刷新
              </button>
            </div>
            <div className="mt-2 space-y-1">
              {plan.items.map((item) => (
                <div key={item.applicationId} className="flex items-center gap-2 text-[11px]">
                  <span className="w-12 shrink-0 text-muted">批次 {item.batchIndex}</span>
                  <span className="w-32 shrink-0 truncate">{item.applicationName}</span>
                  <span className="w-24 shrink-0 truncate font-mono">{item.imageTag}</span>
                  <span
                    className={`w-14 shrink-0 ${
                      item.status === 'succeeded'
                        ? 'text-success'
                        : item.status === 'failed'
                          ? 'text-danger'
                          : 'text-muted'
                    }`}
                  >
                    {item.status === 'succeeded'
                      ? '成功'
                      : item.status === 'failed'
                        ? '失败'
                        : item.status === 'running'
                          ? '发布中'
                          : item.status === 'skipped'
                            ? '已跳过'
                            : '等待'}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted">
                    {item.message || '-'}
                  </span>
                  {item.releaseId && (
                    <span className="shrink-0 font-mono text-muted">
                      {item.releaseId.slice(0, 8)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
