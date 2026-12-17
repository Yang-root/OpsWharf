import { useEffect, useRef, useState } from 'react'
import { ShieldCheck, X } from 'lucide-react'
import type { AiUsageStats } from '@shared/api'
import { useAiStore } from '../../stores/ai.store'

const WRITE_TOOLS = [
  { name: 'ops_mysql_write', label: 'MySQL 写操作', hint: 'INSERT / UPDATE / DELETE' },
  { name: 'ops_postgres_write', label: 'PostgreSQL 写操作', hint: 'INSERT / UPDATE / DELETE' },
  { name: 'ops_redis_write', label: 'Redis 写命令', hint: 'SET / DEL / HSET 等白名单' },
  { name: 'ops_sftp_write', label: 'SSH 文件写入', hint: '写入用户主目录内的文本文件' },
  { name: 'ops_create_inspection_plan', label: '创建巡检计划', hint: '审批后启用仅在工作台留存结果的定时巡检' }
] as const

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
  const loading = useAiStore((s) => s.governanceLoading)
  const error = useAiStore((s) => s.governanceError)
  const loadGovernance = useAiStore((s) => s.loadGovernance)
  const setPolicy = useAiStore((s) => s.setPolicy)
  const clearMemory = useAiStore((s) => s.clearMemory)

  const [confirmClear, setConfirmClear] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void loadGovernance()
  }, [loadGovernance])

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
      className="absolute right-2 top-11 z-30 w-[300px] rounded-xl border border-line bg-panel p-3 shadow-xl"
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

      <section className="mt-2 rounded-lg border border-line bg-panel-soft/40 p-2">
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

      <section className="mt-2 rounded-lg border border-line bg-panel-soft/40 p-2">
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

      <section className="mt-2 rounded-lg border border-line bg-panel-soft/40 p-2">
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

      <section className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-line bg-panel-soft/40 p-2">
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
