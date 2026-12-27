import { useEffect, useRef, useState } from 'react'
import { ShieldCheck, X } from 'lucide-react'
import type { AiUsageStats, GovernanceOverview } from '@shared/api'
import { APPROVAL_RISK_LABELS } from '../../../../shared/contracts/approval'
import { useAiStore } from '../../stores/ai.store'
import { formatGrantRemainingMinutes } from './SessionApprovalGrantsBar'

import { WRITE_TOOLS } from '@shared/contracts/write-tools'

function formatTokens(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value)
}

function contextText(stats: AiUsageStats | undefined): string {
  if (!stats || stats.percent === null || stats.used === null || stats.size === null) return '—'
  return `${stats.percent}% · ${formatTokens(stats.used)}/${formatTokens(stats.size)}`
}

interface AiGovernancePopoverProps {
  onClose: () => void
}

/** AI 治理浮层：用量、审批策略与连接记忆。 */
export function AiGovernancePopover({ onClose }: AiGovernancePopoverProps) {
  const usage = useAiStore((s) => s.usage)
  const policy = useAiStore((s) => s.policy)
  const memory = useAiStore((s) => s.memory)
  const approvalGrants = useAiStore((s) => s.approvalGrants)
  const loadApprovalGrants = useAiStore((s) => s.loadApprovalGrants)
  const revokeApprovalGrant = useAiStore((s) => s.revokeApprovalGrant)
  const loading = useAiStore((s) => s.governanceLoading)
  const error = useAiStore((s) => s.governanceError)
  const loadGovernance = useAiStore((s) => s.loadGovernance)
  const setPolicy = useAiStore((s) => s.setPolicy)
  const clearMemory = useAiStore((s) => s.clearMemory)

  const [metrics,setMetrics]=useState<GovernanceOverview|null>()
  useEffect(()=>{
    let active=true
    const refresh=()=>window.api.ai.governanceOverview().then(data=>{if(active) setMetrics(data)})
      .catch(()=>{if(active) setMetrics(null)})
    void refresh()
    const timer=setInterval(refresh,60000)
    return ()=>{active=false;clearInterval(timer)}
  },[])
  const [confirmClear, setConfirmClear] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void loadGovernance()
    void loadApprovalGrants()
  }, [loadGovernance, loadApprovalGrants])

  useEffect(() => {
    const onMouseDown = (event: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onClose() }
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  const ready = policy !== null
  const requireProdConfirm = policy?.requireProdConfirm ?? true
  const deniedTools = policy?.deniedWriteTools ?? []
  const subagentEnabled = policy?.subagentEnabled ?? false
  const requests = (usage?.agent.requests ?? 0) + (usage?.copilot.requests ?? 0)
  const toolCalls = usage?.agent.toolCalls ?? 0

  const toggleTool = (name: string, denied: boolean): void => {
    if (!policy) return
    const next = denied
      ? [...deniedTools, name]
      : deniedTools.filter((item) => item !== name)
    void setPolicy({ deniedWriteTools: next, requireProdConfirm, subagentEnabled })
  }

  return (
    <div
      ref={rootRef}
      className="absolute right-2 top-11 z-30 w-[min(330px,95%)] max-h-[calc(100vh-120px)] overflow-y-auto rounded-2xl border border-line bg-panel p-3 shadow-[var(--app-shadow-pop)]"
    >
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
          <ShieldCheck size={13} className="text-brand" />
          AI 治理
        </p>
        <button
          type="button"
          onClick={onClose}
          title="关闭"
          aria-label="关闭治理面板"
          className="icon-btn h-6 w-6"
        >
          <X size={12} />
        </button>
      </div>

      <section data-governance-summary className="mt-2 space-y-1 rounded-xl border border-line p-2.5 text-[12px]">
        <p className="font-medium text-ink">Agent 近 24 小时</p>
        {metrics ? <>
          <div className="grid grid-cols-2 gap-1 text-ink">
            <span>调用 {metrics.calls} 次</span><span>失败 {metrics.failures} 次</span>
            <span>拒绝 {metrics.denied} 次</span><span>限流 {metrics.throttled} 次</span>
            <span>待核对回执 {metrics.manual}</span><span>P95 {metrics.p95Ms===null?'—':metrics.p95Ms+' ms'}</span>
          </div>
          {!metrics.calls && <p className="text-muted">窗口内暂无调用记录</p>}
          <p className="text-muted">凭据满 90 天 {metrics.overdue} 项 · 日期未知 {metrics.unknownAge} 项</p>
          {metrics.partial && <p className="text-danger">仅统计最近 4 MiB 中可解析的记录</p>}
          {metrics.alerts.map(alert=><p role="alert" key={alert} className="text-danger">{alert}</p>)}
        </> : <p className="text-muted">{metrics===null?'指标读取失败，请检查本机审计与凭据存储':'读取中…'}</p>}
      </section>

      <section className="mt-2 rounded-xl bg-panel-soft/60 p-2.5">
        <p className="text-[12px] font-medium text-muted">本次启动用量</p>
        <div className="mt-1 grid grid-cols-2 gap-1 text-[12px] text-ink">
          <p>请求：{requests}</p>
          <p>工具调用：{toolCalls}</p>
          <p className="col-span-2 truncate">Agent 上下文：{contextText(usage?.agent)}</p>
          <p className="col-span-2 truncate">Copilot 上下文：{contextText(usage?.copilot)}</p>
          <p className="col-span-2 text-muted">
            Agent 峰值：{usage?.agent.peakUsed === null || usage?.agent.peakUsed === undefined
              ? '—'
              : formatTokens(usage.agent.peakUsed)}
          </p>
        </div>
        <p className="mt-1 text-[12px] leading-3 text-muted">
          token 用量来自 ACP usage_update，费用以 DeepSeek 控制台为准。
        </p>
      </section>

      <section className="mt-2 rounded-xl bg-panel-soft/60 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[12px] font-medium text-muted">当前任务临时授权</p>
          {approvalGrants.length > 0 && (
            <button
              type="button"
              onClick={() => void revokeApprovalGrant({ all: true })}
              className="btn btn-ghost h-6 px-2 text-[11.5px] text-danger"
            >
              全部撤销
            </button>
          )}
        </div>
        {approvalGrants.length === 0 ? (
          <p className="mt-1 text-[12px] text-muted">暂无活跃的「本次对话允许」临时授权</p>
        ) : (
          <ul className="mt-1.5 space-y-1.5">
            {approvalGrants.map((grant) => (
              <li
                key={grant.grantId}
                className="flex flex-wrap items-center gap-1 rounded-lg bg-panel px-2 py-1.5 text-[11.5px]"
              >
                <span className="font-medium text-ink">{grant.connectionName}</span>
                <span className="chip">{grant.categoryLabel}</span>
                <span className="chip chip-info">{APPROVAL_RISK_LABELS[grant.maxRisk]}</span>
                <span className="font-mono text-muted">
                  已用 {grant.hitCount}/{grant.maxHits} 次
                </span>
                <span className="text-muted">
                  · {formatGrantRemainingMinutes(grant.expiresAt)}
                </span>
                <button
                  type="button"
                  onClick={() => void revokeApprovalGrant({ grantId: grant.grantId })}
                  className="btn btn-ghost ml-auto h-5 px-1.5 text-[11px] text-danger"
                >
                  撤销
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-2 rounded-xl bg-panel-soft/60 p-2.5">
        <p className="text-[12px] font-medium text-muted">审批策略</p>
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <span className="text-[12px] text-ink">生产连接写操作需二次确认</span>
          <button
            type="button"
            role="switch"
            aria-checked={requireProdConfirm}
            aria-label="生产连接写操作需二次确认"
            disabled={!ready || loading}
            onClick={() =>
              policy
                ? void setPolicy({
                    deniedWriteTools: deniedTools,
                    requireProdConfirm: !requireProdConfirm,
                    subagentEnabled
                  })
                : undefined
            }
            className={`relative h-4 w-7 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              requireProdConfirm ? 'bg-brand' : 'bg-line'
            }`}
          >
            <span
              className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-transform ${
                requireProdConfirm ? 'translate-x-3.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
        <p className="mt-1 text-[12px] leading-3 text-muted">
          策略只允许加严：所有写操作仍需逐次审批，禁用后工具直接拒绝。
        </p>
        <div className="mt-1.5 space-y-1">
          {WRITE_TOOLS.map((tool) => {
            const denied = deniedTools.includes(tool.name)
            return (
              <label
                key={tool.name}
                className="flex cursor-pointer items-start gap-1.5 text-[12px] text-ink"
              >
                <input
                  type="checkbox"
                  checked={denied}
                  disabled={!ready || loading}
                  onChange={(event) => toggleTool(tool.name, event.target.checked)}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span>禁止 {tool.label}</span>
                  <span className="ml-1 text-[12px] text-muted">{tool.hint}</span>
                </span>
              </label>
            )
          })}
        </div>
      </section>

      <section className="mt-2 rounded-xl bg-panel-soft/60 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span
            className={`text-[12px] font-medium ${subagentEnabled ? 'text-danger' : 'text-muted'}`}
          >
            实验：允许子代理
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={subagentEnabled}
            aria-label="允许子代理（实验）"
            disabled={!ready || loading}
            onClick={() =>
              policy
                ? void setPolicy({
                    deniedWriteTools: deniedTools,
                    requireProdConfirm,
                    subagentEnabled: !subagentEnabled
                  })
                : undefined
            }
            className={`relative h-4 w-7 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              subagentEnabled ? 'bg-danger' : 'bg-line'
            }`}
          >
            <span
              className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-transform ${
                subagentEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
        <ul className="mt-1 space-y-0.5 text-[12px] leading-3 text-muted">
          <li>· 子代理继承当前作用域与全部 ops 工具；写操作仍需逐次审批。</li>
          <li>· 审计可记录工具调用，但无法区分主 / 子会话；子代理 token 不计入用量面板。</li>
          <li>· 需重启应用生效；关闭后恢复现有边界。</li>
        </ul>
      </section>

      <section className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-panel-soft/60 p-2.5">
        <div className="min-w-0">
          <p className="text-[12px] font-medium text-muted">连接记忆</p>
          <p className="truncate text-[12px] text-ink">已记录 {memory?.total ?? 0} 个连接</p>
        </div>
        {confirmClear ? (
          <div className="flex shrink-0 gap-1">
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                setConfirmClear(false)
                void clearMemory()
              }}
              className="btn h-6 bg-danger/10 px-2 text-[12px] text-danger hover:bg-danger/15"
            >
              确认清空
            </button>
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              className="btn btn-ghost h-6 px-2 text-[12px]"
            >
              取消
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={loading || !memory || memory.total === 0}
            onClick={() => setConfirmClear(true)}
            className="btn btn-ghost h-6 shrink-0 px-2 text-[12px] disabled:opacity-40"
          >
            清空记忆
          </button>
        )}
      </section>

      {error ? <p className="mt-1.5 text-[12px] leading-4 text-danger">{error}</p> : null}
    </div>
  )
}
