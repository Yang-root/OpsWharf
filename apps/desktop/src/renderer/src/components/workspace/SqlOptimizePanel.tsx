import { AlertCircle, ArrowRight, Copy, Loader2, Sparkles, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  SqlOptimizationCompare,
  SqlOptimizationSuggestion,
  SqlOptimizeDialect
} from '@shared/api'
import { formatSqlOptimizationPrompt } from '../../lib/sql-optimize-prompt'
import { useAiStore } from '../../stores/ai.store'
import { useLayoutStore } from '../../stores/layout.store'
import { useWorkspaceStore, type SqlTab } from '../../stores/workspace.store'

interface SqlOptimizePanelProps {
  tab: SqlTab
  onClose: () => void
}

const DIALECT_LABEL: Record<SqlOptimizeDialect | 'sqlite', string> = {
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
  sqlite: 'SQLite'
}

const SEVERITY_META = {
  critical: { label: '严重', chip: 'chip-danger', dot: 'bg-danger' },
  warning: { label: '警告', chip: 'chip-warn', dot: 'bg-warn' },
  info: { label: '提示', chip: '', dot: 'bg-muted/60' }
} as const

const KIND_LABEL = { index: '索引', rewrite: '改写', general: '通用' } as const

const VERDICT_META = {
  better: { label: '更好', chip: 'chip-success' },
  worse: { label: '更差', chip: 'chip-danger' },
  similar: { label: '接近', chip: 'chip-warn' },
  unknown: { label: '无法比较', chip: '' }
} as const

function formatNumber(value: number | null): string {
  if (value === null) return '—'
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}

function formatPercent(value: number | null): string {
  return value === null ? '—' : `${value}%`
}

function formatDelta(value: number | null): string {
  if (value === null) return '—'
  if (value === 0) return '持平'
  return value > 0 ? `+${value}%` : `${value}%`
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-panel-soft/50 px-2 py-1.5">
      <p className="text-[12px] text-muted">{label}</p>
      <p className="mt-0.5 truncate font-mono text-[12px] text-ink">{value}</p>
    </div>
  )
}

function CompareResult({ compare }: { compare: SqlOptimizationCompare }) {
  const meta = VERDICT_META[compare.verdict]
  const rows = [
    {
      label: '总成本',
      original: formatNumber(compare.original.totalCost),
      candidate: formatNumber(compare.candidate.totalCost),
      delta: compare.costDeltaPercent
    },
    {
      label: '预估扫描行数',
      original: formatNumber(compare.original.totalRows),
      candidate: formatNumber(compare.candidate.totalRows),
      delta: compare.rowsDeltaPercent
    },
    {
      label: '警告数',
      original: String(compare.original.warnings.length),
      candidate: String(compare.candidate.warnings.length),
      delta: null
    }
  ]

  return (
    <div className="mt-2 rounded-xl border border-line bg-panel-soft/40 p-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`chip ${meta.chip}`}>{meta.label}</span>
        <span className="min-w-0 flex-1 text-[12px] leading-4 text-muted">
          {compare.summary}
        </span>
      </div>
      <table className="mt-2 w-full border-collapse text-[12px]">
        <thead className="text-muted">
          <tr>
            <th className="py-1 text-left font-medium">指标</th>
            <th className="py-1 text-right font-medium">原始</th>
            <th className="py-1 text-right font-medium">候选</th>
            <th className="py-1 text-right font-medium">变化</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-t border-line/50">
              <td className="py-1 text-muted">{row.label}</td>
              <td className="py-1 text-right font-mono text-ink">{row.original}</td>
              <td className="py-1 text-right font-mono text-ink">{row.candidate}</td>
              <td className="py-1 text-right font-mono text-muted">
                {row.delta === null ? '—' : formatDelta(row.delta)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {compare.candidate.warnings.length > 0 && (
        <p className="mt-1.5 text-[12px] leading-4 text-warn">
          候选计划警告：{compare.candidate.warnings.join('；')}
        </p>
      )}
    </div>
  )
}

function SuggestionCard({
  suggestion,
  onCopy
}: {
  suggestion: SqlOptimizationSuggestion
  onCopy: (text: string) => void
}) {
  const meta = SEVERITY_META[suggestion.severity]
  const ddl = suggestion.ddl

  return (
    <div className="rounded-xl border border-line bg-panel-soft/30 p-2.5">
      <div className="flex items-start gap-2">
        <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${meta.dot}`} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[12px] font-medium text-ink">{suggestion.title}</span>
            <span className={`chip ${meta.chip}`}>{meta.label}</span>
            <span className="chip">{KIND_LABEL[suggestion.kind]}</span>
          </div>
          <p className="mt-1 text-[12px] leading-4 text-muted">{suggestion.detail}</p>
          {ddl && (
            <div className="mt-1.5 flex items-start gap-1.5 rounded-md border border-line bg-panel px-2 py-1.5">
              <code className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-[12px] leading-4 text-ink">
                {ddl}
              </code>
              <button
                type="button"
                onClick={() => onCopy(ddl)}
                title="复制 DDL"
                aria-label="复制 DDL"
                className="icon-btn h-5 w-5 shrink-0"
              >
                <Copy size={10} />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export function SqlOptimizePanel({ tab, onClose }: SqlOptimizePanelProps) {
  const analyze = useWorkspaceStore((s) => s.analyzeSqlOptimization)
  const compare = useWorkspaceStore((s) => s.compareSqlOptimization)
  const setAiCollapsed = useLayoutStore((s) => s.setAiCollapsed)
  const setAiMode = useLayoutStore((s) => s.setAiMode)
  const aiInit = useAiStore((s) => s.init)

  const [candidate, setCandidate] = useState(tab.optimizationCompare?.candidate.sql ?? '')
  const [notice, setNotice] = useState<string | null>(null)
  const [explaining, setExplaining] = useState(false)

  const report = tab.optimization
  const dialect = report?.dialect ?? tab.dialect

  useEffect(() => {
    if (tab.optimizationCompare) {
      setCandidate(tab.optimizationCompare.candidate.sql)
    }
  }, [tab.optimizationCompare])

  async function copyText(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      setNotice('已复制 DDL')
    } catch {
      try {
        const helper = document.createElement('textarea')
        helper.value = text
        helper.style.position = 'fixed'
        helper.style.opacity = '0'
        document.body.appendChild(helper)
        helper.select()
        document.execCommand('copy')
        helper.remove()
        setNotice('已复制 DDL')
      } catch {
        setNotice('复制失败：剪贴板不可用')
      }
    }
  }

  async function explain(): Promise<void> {
    if (!report) return
    setExplaining(true)
    try {
      setAiCollapsed(false)
      setAiMode('agent')
      await aiInit()
      if (useAiStore.getState().status?.configured) {
        await useAiStore
          .getState()
          .send('agent', formatSqlOptimizationPrompt(report), {
            scopeConnectionIds: [tab.connectionId]
          })
      } else {
        setNotice('已打开 AI 面板，请先配置 API Key')
      }
    } finally {
      setExplaining(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-label="SQL 优化"
      className="absolute right-3 top-[46px] z-20 flex max-h-[calc(100%-58px)] w-[min(620px,calc(100%-24px))] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <Sparkles size={13} className="text-brand" />
        <span className="text-[12px] font-medium text-ink">SQL 优化</span>
        <span className="chip">{DIALECT_LABEL[dialect]}</span>
        {notice && <span className="min-w-0 truncate text-[12px] text-success">{notice}</span>}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void analyze(tab.id)}
            disabled={tab.optimizationBusy || !tab.sql.trim()}
            className="btn btn-ghost h-6 px-2 text-[12px]"
          >
            {tab.optimizationBusy && <Loader2 size={10} className="animate-spin" />}
            重新分析
          </button>
          <button
            type="button"
            onClick={onClose}
            title="关闭优化面板"
            aria-label="关闭优化面板"
            className="icon-btn h-6 w-6"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab.optimizationError && (
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/10 px-2.5 py-2 text-[12px] leading-4 text-danger">
            <AlertCircle size={12} className="mt-px shrink-0" />
            <span className="min-w-0 whitespace-pre-wrap break-all">{tab.optimizationError}</span>
          </div>
        )}

        {tab.optimizationBusy && !report ? (
          <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
            <Loader2 size={18} className="animate-spin text-muted" />
            <p className="text-[12px] text-muted">正在执行 EXPLAIN…</p>
          </div>
        ) : !report ? (
          <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
            <p className="text-[12px] text-muted">尚未生成优化报告</p>
            <p className="text-[12px] text-muted">在编辑器中输入 SELECT 后点击「重新分析」</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-4 gap-1.5">
              <Stat label="总成本" value={formatNumber(report.totalCost)} />
              <Stat label="预估扫描行数" value={formatNumber(report.totalRows)} />
              <Stat label="计划节点" value={String(report.nodes.length)} />
              <Stat label="警告" value={String(report.warnings.length)} />
            </div>

            <div>
              <p className="mb-1 text-[12px] text-muted">分析 SQL</p>
              <pre className="max-h-20 overflow-auto whitespace-pre-wrap break-all rounded-xl border border-line bg-panel-soft px-2 py-1.5 font-mono text-[12px] leading-4 text-ink">
                {report.sql}
              </pre>
            </div>

            <div>
              <p className="mb-1 text-[12px] font-medium text-ink">计划节点</p>
              {report.nodes.length === 0 ? (
                <p className="rounded-xl border border-line bg-panel-soft/40 px-2.5 py-2 text-[12px] text-muted">
                  未从计划中解析到表或操作节点
                </p>
              ) : (
                <div className="overflow-hidden rounded-lg border border-line">
                  <table className="w-full border-collapse text-[12px]">
                    <thead className="bg-panel-soft text-muted">
                      <tr>
                        <th className="px-2 py-1.5 text-left font-medium">表 / 节点</th>
                        <th className="px-2 py-1.5 text-left font-medium">访问方式</th>
                        <th className="px-2 py-1.5 text-left font-medium">索引</th>
                        <th className="px-2 py-1.5 text-right font-medium">行数</th>
                        <th className="px-2 py-1.5 text-right font-medium">过滤</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.nodes.map((node, index) => (
                        <tr key={`${node.table}-${index}`} className="border-t border-line/60">
                          <td className="px-2 py-1.5 align-top">
                            <span
                              className={
                                node.kind === 'operation' ? 'text-muted' : 'text-ink'
                              }
                            >
                              {node.table}
                            </span>
                            {node.alias && node.alias !== node.table && (
                              <span className="ml-1 text-muted">({node.alias})</span>
                            )}
                            {node.extra.length > 0 && (
                              <span
                                className="mt-0.5 block max-w-[220px] truncate text-[12px] text-muted"
                                title={node.extra.join('\n')}
                              >
                                {node.extra.join(' · ')}
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-1.5 align-top">
                            <span
                              className={
                                node.accessKind === 'fullScan' ? 'text-danger' : 'text-muted'
                              }
                            >
                              {node.accessType}
                            </span>
                          </td>
                          <td className="max-w-[120px] truncate px-2 py-1.5 align-top font-mono text-muted">
                            {node.key ?? '—'}
                          </td>
                          <td className="px-2 py-1.5 text-right align-top font-mono text-ink">
                            {formatNumber(node.rows)}
                          </td>
                          <td className="px-2 py-1.5 text-right align-top font-mono text-muted">
                            {formatPercent(node.filteredPercent)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {report.warnings.length > 0 && (
              <div className="rounded-lg border border-warn/25 bg-warn/10 px-2.5 py-2">
                <p className="flex items-center gap-1 text-[12px] font-medium text-warn">
                  <AlertCircle size={11} />
                  计划警告
                </p>
                <ul className="mt-1 space-y-0.5 text-[12px] leading-4 text-warn/90">
                  {report.warnings.map((warning) => (
                    <li key={warning}>· {warning}</li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <p className="mb-1 text-[12px] font-medium text-ink">优化建议</p>
              <div className="space-y-1.5">
                {report.suggestions.map((suggestion) => (
                  <SuggestionCard
                    key={suggestion.id}
                    suggestion={suggestion}
                    onCopy={(text) => void copyText(text)}
                  />
                ))}
              </div>
            </div>

            <details className="rounded-xl border border-line bg-panel-soft/30">
              <summary className="cursor-pointer px-2.5 py-1.5 text-[12px] text-muted">
                原始计划 JSON
              </summary>
              <pre className="max-h-40 overflow-auto border-t border-line px-2.5 py-2 font-mono text-[12px] leading-4 text-muted">
                {report.rawPlan}
              </pre>
            </details>

            <div className="rounded-lg border border-line p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-ink">改写对比</span>
                <span className="text-[12px] text-muted">仅 EXPLAIN，不执行 SQL</span>
              </div>
              <textarea
                value={candidate}
                onChange={(event) => setCandidate(event.target.value)}
                rows={3}
                spellCheck={false}
                placeholder="粘贴候选 SELECT，与当前 SQL 对比执行计划…"
                className="field mt-2 w-full resize-y font-mono text-[12px] leading-4"
              />
              <div className="mt-1.5 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void compare(tab.id, candidate)}
                  disabled={!candidate.trim() || tab.optimizationCompareBusy}
                  className="btn btn-primary h-6 px-2 text-[12px]"
                >
                  {tab.optimizationCompareBusy ? (
                    <Loader2 size={10} className="animate-spin" />
                  ) : (
                    <ArrowRight size={10} />
                  )}
                  对比候选 SQL
                </button>
                {tab.optimizationCompare && (
                  <button
                    type="button"
                    onClick={() => setCandidate('')}
                    className="btn btn-ghost h-6 px-1.5 text-[12px]"
                  >
                    清空
                  </button>
                )}
              </div>
              {tab.optimizationCompareError && (
                <p className="mt-1.5 whitespace-pre-wrap break-all text-[12px] leading-4 text-danger">
                  {tab.optimizationCompareError}
                </p>
              )}
              {tab.optimizationCompare && <CompareResult compare={tab.optimizationCompare} />}
            </div>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-line bg-panel-soft/40 px-3 py-2">
        <p className="min-w-0 flex-1 text-[12px] leading-3.5 text-muted">
          只执行 EXPLAIN，不执行原 SQL；建议需人工确认，不会自动创建索引或改写 SQL。
        </p>
        <button
          type="button"
          onClick={() => void explain()}
          disabled={!report || explaining}
          className="btn btn-ghost h-6 px-2 text-[12px]"
        >
          {explaining ? (
            <Loader2 size={10} className="animate-spin" />
          ) : (
            <Sparkles size={10} />
          )}
          让 AI 解读
        </button>
      </div>
    </div>
  )
}
