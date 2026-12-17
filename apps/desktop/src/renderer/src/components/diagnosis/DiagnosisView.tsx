import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  Loader2,
  MinusCircle,
  Play,
  Server,
  Sparkles,
  Stethoscope,
  XCircle
} from 'lucide-react'
import type {
  ConnectionSummary,
  DiagnosisEvidence,
  DiagnosisReport,
  DiagnosisSeverity,
  DiagnosisStep,
  DiagnosisStepStatus,
  QueryCell
} from '@shared/api'
import { formatDiagnosisPrompt } from '../../lib/diagnosis-prompt'
import { useAiStore } from '../../stores/ai.store'
import { useConnectionStore } from '../../stores/connection.store'
import { useDiagnosisStore } from '../../stores/diagnosis.store'
import { useLayoutStore } from '../../stores/layout.store'

const TYPE_LABEL: Record<ConnectionSummary['type'], string> = {
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
  redis: 'Redis',
  ssh: 'SSH',
  sqlite: 'SQLite',
  mongodb: 'MongoDB'
}

const STATUS_META: Record<
  DiagnosisStepStatus,
  { label: string; className: string }
> = {
  ok: { label: '正常', className: 'text-success' },
  warn: { label: '关注', className: 'text-warn' },
  error: { label: '失败', className: 'text-danger' },
  skipped: { label: '跳过', className: 'text-muted' }
}

const SEVERITY_META: Record<
  DiagnosisSeverity,
  { label: string; badge: string; row: string }
> = {
  critical: { label: '严重', badge: 'bg-danger/10 text-danger', row: 'border-danger/25' },
  warning: { label: '警告', badge: 'bg-warn/10 text-warn', row: 'border-warn/25' },
  info: { label: '提示', badge: 'bg-panel-soft text-muted', row: 'border-line' }
}

const SIGNAL_LABEL: Record<string, string> = {
  hostUptimeSeconds: '主机运行时长(s)',
  load1: '1 分钟负载',
  loadPerCpu: '每核负载',
  memoryPercent: '内存使用率(%)',
  diskPercent: '磁盘使用率(%)',
  logLineCount: '日志行数',
  logErrorCount: '日志错误数',
  authFailureCount: '认证失败次数',
  dbUptimeSeconds: '数据库运行时长(s)',
  threadsConnected: '已连接线程',
  threadsRunning: '运行线程',
  slowQueries: '慢查询累计',
  maxConnections: '最大连接数',
  currentConnections: '当前连接数',
  connectionPercent: '连接使用率(%)',
  activeCount: '活动会话',
  longQueryCount: '长查询数',
  lockWaitCount: '锁等待数'
}

function formatCell(value: QueryCell): string {
  if (value === null) return 'NULL'
  return String(value)
}

function StepIcon({ status }: { status: DiagnosisStepStatus }) {
  if (status === 'ok') return <CheckCircle2 size={14} className="text-success" />
  if (status === 'warn') return <AlertTriangle size={14} className="text-warn" />
  if (status === 'error') return <XCircle size={14} className="text-danger" />
  return <MinusCircle size={14} className="text-muted" />
}

function EvidenceTable({ evidence }: { evidence: DiagnosisEvidence }) {
  if (evidence.kind === 'metrics') {
    const metrics = evidence.metrics
    const rows: [string, string][] = [
      ['负载 (1/5/15m)', `${metrics.load1 ?? '—'} / ${metrics.load5 ?? '—'} / ${metrics.load15 ?? '—'}`],
      ['CPU 核数', metrics.cpuCount === null ? '—' : String(metrics.cpuCount)],
      ['内存使用', metrics.memoryUsed === null ? '—' : String(metrics.memoryUsed)],
      ['内存总量', metrics.memoryTotal === null ? '—' : String(metrics.memoryTotal)],
      ['磁盘使用', metrics.diskUsed === null ? '—' : String(metrics.diskUsed)],
      ['磁盘总量', metrics.diskTotal === null ? '—' : String(metrics.diskTotal)],
      ['运行时长(s)', metrics.uptimeSeconds === null ? '—' : String(metrics.uptimeSeconds)]
    ]
    return (
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-[12px]">
          <tbody>
            {rows.map(([name, value]) => (
              <tr key={name} className="border-b border-line/60 last:border-b-0">
                <td className="whitespace-nowrap px-2.5 py-1.5 text-muted">{name}</td>
                <td className="px-2.5 py-1.5 font-mono text-ink">{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  if (evidence.kind === 'log') {
    const lines = (evidence.matched.length > 0 ? evidence.matched : evidence.lines).slice(0, 40)
    return (
      <div>
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-canvas px-2.5 py-2 font-mono text-[12px] leading-4 text-ink">
          {lines.length > 0 ? lines.join('\n') : '无可读日志'}
        </pre>
        <p className="mt-1 text-[12px] text-muted">
          共 {evidence.totalLines} 行
          {evidence.truncated ? ' · 已截断' : ''}
          {evidence.matched.length > 0 ? ` · 命中 ${evidence.matched.length} 行` : ''}
        </p>
      </div>
    )
  }

  const rows = evidence.rows.slice(0, 10)
  return (
    <div>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-[12px]">
          <thead>
            <tr className="border-b border-line bg-panel-soft/60">
              {evidence.columns.map((column, columnIndex) => (
                <th
                  key={`${column}-${columnIndex}`}
                  className="whitespace-nowrap px-2.5 py-1.5 text-left font-medium text-muted"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr
                key={rowIndex}
                className="border-b border-line/60 last:border-b-0"
              >
                {row.map((cell, cellIndex) => (
                  <td
                    key={cellIndex}
                    className="max-w-[260px] truncate px-2.5 py-1.5 font-mono text-ink"
                    title={formatCell(cell)}
                  >
                    {formatCell(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-[12px] text-muted">
        共 {evidence.rowCount} 行
        {evidence.truncated ? ' · 已截断' : ''}
        {rows.length < evidence.rowCount ? ' · 仅展示前 10 行' : ''}
      </p>
    </div>
  )
}

function StepCard({ step, index }: { step: DiagnosisStep; index: number }) {
  const [open, setOpen] = useState(false)
  const meta = STATUS_META[step.status]
  const signals = Object.entries(step.signals ?? {})

  return (
    <div className="rounded-xl border border-line bg-panel">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left"
      >
        <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-panel-soft text-[12px] font-semibold text-muted">
          {index + 1}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <StepIcon status={step.status} />
            <span className="text-[12px] font-medium text-ink">{step.title}</span>
            <span className={`text-[12px] ${meta.className}`}>{meta.label}</span>
            <span className="text-[12px] text-muted">{step.connectionName}</span>
            <span className="ml-auto text-[12px] text-muted">{step.durationMs}ms</span>
          </div>
          <p className="mt-1 text-[12px] leading-4 text-muted">{step.summary}</p>
          {step.error ? (
            <p className="mt-1 text-[12px] leading-4 text-danger">{step.error}</p>
          ) : null}
        </div>
        {open ? (
          <ChevronDown size={14} className="mt-0.5 shrink-0 text-muted" />
        ) : (
          <ChevronRight size={14} className="mt-0.5 shrink-0 text-muted" />
        )}
      </button>

      {open ? (
        <div className="space-y-2 border-t border-line px-3 py-2.5">
          {signals.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {signals.map(([key, value]) => (
                <span key={key} className="chip">
                  {SIGNAL_LABEL[key] ?? key}：{value}
                </span>
              ))}
            </div>
          ) : null}
          {step.evidence ? (
            <EvidenceTable evidence={step.evidence} />
          ) : (
            <p className="text-[12px] text-muted">该步骤没有结构化证据。</p>
          )}
        </div>
      ) : null}
    </div>
  )
}

function HostComparison({ report }: { report: DiagnosisReport }) {
  const value = (number?: number, unit = '') => number === undefined ? '—' : number + unit
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-panel">
      <table aria-label="主机资源对比" className="w-full whitespace-nowrap text-right text-[12px] tabular-nums">
        <thead className="bg-panel-soft text-muted">
          <tr>{['SSH 主机', '每核负载', '内存', '磁盘', '采集结果'].map(label =>
            <th key={label} className="px-3 py-2 font-medium first:text-left">{label}</th>)}</tr>
        </thead>
        <tbody>
          {report.steps.map((step, index) => {
            const target = report.targets[index]
            const s = step.signals
            const partial = !s || [s.loadPerCpu, s.memoryPercent, s.diskPercent].some(metric => !Number.isFinite(metric))
            const findings = report.findings.filter(f => f.evidenceStepIds.includes(step.id))
            const critical = findings.some(f => f.severity === 'critical')
            const failed = step.status === 'error'
            const label = failed ? '采集失败' : [
              critical ? '严重' : findings.length ? '警告' : '', partial ? '部分缺失' : ''
            ].filter(Boolean).join(' · ') || '正常'
            return (
              <tr key={step.id} className="border-t border-line">
                <td className="max-w-[220px] px-3 py-2 text-left">
                  <p className="truncate" title={step.connectionName}>{step.connectionName}</p>
                  <p className="truncate text-muted" title={target.host}>{target.host}:{target.port}</p>
                </td>
                <td className="px-3">{value(s?.loadPerCpu)}</td>
                <td className="px-3">{value(s?.memoryPercent, '%')}</td>
                <td className="px-3">{value(s?.diskPercent, '%')}</td>
                <td className={`px-3 ${failed || critical ? 'text-danger' : partial || findings.length ? 'text-warn' : 'text-muted'}`}>{label}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="border-t border-line px-3 py-2 text-[12px] text-muted">按连接计数，采样时间略有差异。— 表示未采到该指标。</p>
    </div>
  )
}

function ReportPanel({ report }: { report: DiagnosisReport }) {
  const setAiCollapsed = useLayoutStore((s) => s.setAiCollapsed)
  const setAiMode = useLayoutStore((s) => s.setAiMode)
  const aiInit = useAiStore((s) => s.init)
  const [explaining, setExplaining] = useState(false)

  const severe = report.findings.filter((item) => item.severity !== 'info').length
  const critical = report.findings.filter((item) => item.severity === 'critical').length
  const warning = report.findings.filter((item) => item.severity === 'warning').length

  const explain = async (): Promise<void> => {
    setExplaining(true)
    try {
      setAiCollapsed(false)
      setAiMode('agent')
      const prompt = formatDiagnosisPrompt(report)
      await aiInit()
      if (useAiStore.getState().status?.configured) {
        await useAiStore
          .getState()
          .send('agent', prompt, { scopeConnectionIds: report.scopeConnectionIds })
      }
    } finally {
      setExplaining(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[12px] text-muted">
              {new Date(report.startedAt).toLocaleString()} · {report.durationMs}ms
            </p>
            <p className="mt-1 text-[14px] font-semibold leading-6 text-ink">{report.conclusion}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {report.targets.map((target) => (
                <span key={target.connectionId} className="chip">
                  {TYPE_LABEL[target.type]} · {target.name}
                </span>
              ))}
              <span className="chip">严重 {critical}</span>
              <span className="chip">警告 {warning}</span>
              {severe === 0 && report.steps.every(step => step.status === 'ok') ? <span className="chip">无异常发现</span> : null}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void explain()}
            disabled={explaining}
            className="btn bg-brand-soft text-[12px] text-brand hover:bg-brand/15"
          >
            {explaining ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
            让 AI 解读
          </button>
        </div>
      </div>

      {report.playbookId === 'host-group' && <HostComparison report={report} />}
      {report.findings.length > 0 ? (
        <div className="space-y-1.5">
          {report.findings.map((finding) => {
            const meta = SEVERITY_META[finding.severity]
            return (
              <div key={finding.id} className={`rounded-lg border bg-panel px-3 py-2 ${meta.row}`}>
                <div className="flex items-center gap-2">
                  <span className={`rounded px-1.5 py-0.5 text-[12px] font-medium ${meta.badge}`}>
                    {meta.label}
                  </span>
                  <span className="text-[12px] font-medium text-ink">{finding.title}</span>
                  <span className="ml-auto text-[12px] text-muted">
                    证据：{finding.evidenceStepIds.join(', ')}
                  </span>
                </div>
                <p className="mt-1 text-[12px] leading-5 text-muted">{finding.detail}</p>
              </div>
            )
          })}
        </div>
      ) : null}

      <div className="space-y-1.5">
        {report.steps.map((step, index) => (
          <StepCard key={step.id} step={step} index={index} />
        ))}
      </div>
    </div>
  )
}

export function DiagnosisView() {
  const playbooks = useDiagnosisStore((s) => s.playbooks)
  const loaded = useDiagnosisStore((s) => s.loaded)
  const report = useDiagnosisStore((s) => s.report)
  const running = useDiagnosisStore((s) => s.running)
  const error = useDiagnosisStore((s) => s.error)
  const load = useDiagnosisStore((s) => s.load)
  const run = useDiagnosisStore((s) => s.run)

  const connections = useConnectionStore((s) => s.items)
  const loadConnections = useConnectionStore((s) => s.load)

  const [playbookId, setPlaybookId] = useState('')
  const [selectedHosts, setSelectedHosts] = useState<string[]>([])
  const group = playbookId === 'host-group'
  const [sshId, setSshId] = useState('')
  const [sqlId, setSqlId] = useState('')

  useEffect(() => {
    void load()
    void loadConnections()
  }, [load, loadConnections])

  useEffect(() => {
    if (!playbookId && playbooks.length > 0) setPlaybookId(playbooks[0].id)
  }, [playbookId, playbooks])

  const playbook = playbooks.find((item) => item.id === playbookId) ?? null
  const needSsh = playbook?.requires.includes('ssh') ?? false
  const needSql = playbook?.requires.includes('sql') ?? false

  const sshConnections = useMemo(
    () => connections.filter((item) => item.type === 'ssh'),
    [connections]
  )
  const sqlConnections = useMemo(
    () => connections.filter((item) => item.type === 'mysql' || item.type === 'postgres'),
    [connections]
  )

  useEffect(() => {
    if (needSsh && !sshConnections.some((item) => item.id === sshId)) {
      setSshId(sshConnections[0]?.id ?? '')
    }
  }, [needSsh, sshConnections, sshId])

  useEffect(() => {
    if (needSql && !sqlConnections.some((item) => item.id === sqlId)) {
      setSqlId(sqlConnections[0]?.id ?? '')
    }
  }, [needSql, sqlConnections, sqlId])

  const groupIds = selectedHosts.filter(id => sshConnections.some(c => c.id === id))
  const canRun =
    Boolean(playbook) &&
    !running &&
    (group ? groupIds.length >= 2 && groupIds.length <= 8 : !needSsh || Boolean(sshId)) &&
    (!needSql || Boolean(sqlId))

  const start = (): void => {
    if (!playbook || !canRun) return
    void run({
      playbookId: playbook.id,
      ...(group ? { sshConnectionIds: groupIds } : needSsh ? { sshConnectionId: sshId } : {}),
      ...(needSql ? { sqlConnectionId: sqlId } : {})
    })
  }

  return (
    <div className="mx-auto max-w-[1180px] px-6 py-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-[18px] font-semibold text-ink">
            <Stethoscope size={18} className="text-brand" />
            诊断剧本
          </h1>
          <p className="mt-1 text-[12px] leading-5 text-muted">
            可按异常线索追加只读检查，也可选择完整剧本。每一步都保留采集结果。
          </p>
        </div>
        {report ? (
          <span className="chip">
            最近一次：{report.playbookName} · {report.steps.length} 步
          </span>
        ) : null}
      </header>

      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
        <aside className="space-y-3">
          <div className="rounded-xl border border-line bg-panel p-3">
            <p className="text-[12px] font-medium text-muted">选择剧本</p>
            <div className="mt-2 space-y-1.5">
              {playbooks.map((item) => {
                const active = item.id === playbookId
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={running}
                    aria-pressed={active}
                    onClick={() => setPlaybookId(item.id)}
                    className={`w-full rounded-lg border px-2.5 py-2 text-left transition-colors ${
                      active
                        ? 'border-brand/40 bg-brand-soft'
                        : 'border-line bg-panel hover:bg-panel-soft'
                    }`}
                  >
                    <p className={`text-[12px] font-medium ${active ? 'text-brand' : 'text-ink'}`}>
                      {item.name}
                    </p>
                    <p className="mt-0.5 text-[12px] leading-4 text-muted">{item.description}</p>
                    <div className="mt-1 flex gap-1">
                      {item.requires.map((requirement) => (
                        <span key={requirement} className="chip">
                          {requirement === 'ssh' ? (
                            <>
                              <Server size={9} /> SSH
                            </>
                          ) : (
                            <>
                              <Database size={9} /> SQL
                            </>
                          )}
                        </span>
                      ))}
                    </div>
                  </button>
                )
              })}
              {loaded && playbooks.length === 0 ? (
                <p className="py-4 text-center text-[12px] text-muted">暂无诊断剧本</p>
              ) : null}
            </div>
          </div>

          <div className="space-y-2.5 rounded-xl border border-line bg-panel p-3">
            <p className="text-[12px] font-medium text-muted">目标连接</p>
            {group ? (
              <fieldset disabled={running} className="min-w-0">
                <legend className="mb-1 text-[12px] text-muted">SSH 主机 · 已选 {groupIds.length} / 8，至少 2 台</legend>
                <div className="max-h-56 overflow-y-auto">
                  {sshConnections.length < 2 && <p className="py-2 text-[12px] text-muted">请先添加至少两个 SSH 连接。</p>}
                  {sshConnections.map(item => {
                    const index = groupIds.indexOf(item.id)
                    const checked = index >= 0
                    return (
                      <label key={item.id} className="flex items-center gap-2 rounded-md px-1 py-1 text-[12px] hover:bg-panel-soft">
                        <input type="checkbox" checked={checked} disabled={!checked && groupIds.length >= 8}
                          onChange={() => setSelectedHosts(checked ? groupIds.filter(id => id !== item.id) : [...groupIds, item.id])} />
                        <span className="min-w-0">
                          <span className="block truncate" title={item.name}>{checked && (index + 1) + ' · '}{item.name}</span>
                          <span className="block truncate text-muted">{item.host}:{item.port}</span>
                        </span>
                      </label>
                    )
                  })}
                </div>
              </fieldset>
            ) : needSsh ? (
              <label className="block">
                <span className="mb-1 flex items-center gap-1 text-[12px] text-muted">
                  <Server size={10} /> SSH 主机
                </span>
                <select
                  value={sshId}
                  onChange={(event) => setSshId(event.target.value)}
                  className="field text-[12px]"
                  disabled={running}
                >
                  {sshConnections.length === 0 ? <option value="">无可用 SSH 连接</option> : null}
                  {sshConnections.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.host}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {needSql ? (
              <label className="block">
                <span className="mb-1 flex items-center gap-1 text-[12px] text-muted">
                  <Database size={10} /> 数据库
                </span>
                <select
                  value={sqlId}
                  onChange={(event) => setSqlId(event.target.value)}
                  className="field text-[12px]"
                  disabled={running}
                >
                  {sqlConnections.length === 0 ? (
                    <option value="">无可用 MySQL / PostgreSQL 连接</option>
                  ) : null}
                  {sqlConnections.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {TYPE_LABEL[item.type]}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <button
              type="button"
              onClick={start}
              disabled={!canRun}
              className="btn btn-primary w-full text-[12px]"
            >
              {running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
              {running ? '诊断中…' : '开始诊断'}
            </button>
            <p className="text-[12px] leading-4 text-muted">
              全部步骤只读；不执行写操作，不接受自定义 SQL 或命令。
            </p>
          </div>

          {error ? (
            <div className="rounded-xl border border-danger/30 bg-danger/5 px-3 py-2 text-[12px] leading-5 text-danger">
              {error}
            </div>
          ) : null}
        </aside>

        <main className="min-w-0">
          {report ? (
            <ReportPanel report={report} />
          ) : (
            <div className="grid min-h-[320px] place-items-center rounded-xl border border-dashed border-line bg-panel/50 px-6 py-10 text-center">
              <div className="max-w-[320px]">
                <div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-xl bg-brand-soft text-brand">
                  <Stethoscope size={19} />
                </div>
                <p className="text-[12px] font-medium text-ink">选择剧本与目标连接</p>
                <p className="mt-1 text-[12px] leading-5 text-muted">
                  运行后会在这里展示确定性结论、分级发现与完整证据时间线；也可以让 AI 基于证据给出解读。
                </p>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
