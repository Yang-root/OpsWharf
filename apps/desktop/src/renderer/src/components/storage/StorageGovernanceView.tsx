import {
  AlertCircle,
  CheckCircle2,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Trash2
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  StorageCleanupPreview,
  StorageCleanupResult,
  StorageScanReport,
  StorageScanRoot
} from '@shared/api'
import { useUiStore } from '../../stores/ui.store'
import { useConnectionStore } from '../../stores/connection.store'

const ROOT_STATUS: Record<StorageScanRoot['status'], { label: string; chip: string }> = {
  ok: { label: '已采集', chip: 'chip-success' },
  partial: { label: '不完整', chip: 'chip-warn' },
  failed: { label: '采集失败', chip: 'chip-danger' }
}

const CLEANUP_STATUS: Record<StorageCleanupResult['status'], { label: string; chip: string }> = {
  succeeded: { label: '已完成', chip: 'chip-success' },
  partial: { label: '部分完成', chip: 'chip-warn' },
  failed: { label: '失败', chip: 'chip-danger' }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.trunc(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(1).replace(/\.0$/, '')} ${units[unit]}`
}

function formatTime(iso: string): string {
  const time = new Date(iso)
  return Number.isNaN(time.getTime()) ? iso : time.toLocaleString()
}

function parseRoots(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\n,]/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  ]
}

function NumberField({
  label,
  value,
  min,
  max,
  onChange,
  disabled
}: {
  label: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
  disabled: boolean
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] text-muted">{label}</span>
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        className="field h-8 text-[12px]"
      />
    </label>
  )
}

export function StorageGovernanceView() {
  const connections = useConnectionStore((s) => s.items)
  const loadConnections = useConnectionStore((s) => s.load)

  const [connectionId, setConnectionId] = useState('')
  const [rootsText, setRootsText] = useState('/var/log')
  const [maxDepth, setMaxDepth] = useState(3)
  const [activeMinutes, setActiveMinutes] = useState(60)
  const [growthDays, setGrowthDays] = useState(7)
  const [logRetentionDays, setLogRetentionDays] = useState(7)
  const [archiveRetentionDays, setArchiveRetentionDays] = useState(30)
  const [largeFileMb, setLargeFileMb] = useState(512)
  const [largeFileAgeDays, setLargeFileAgeDays] = useState(7)

  const [report, setReport] = useState<StorageScanReport | null>(null)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<StorageCleanupPreview | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [confirmedName, setConfirmedName] = useState('')
  const [executing, setExecuting] = useState(false)
  const [result, setResult] = useState<StorageCleanupResult | null>(null)

  useEffect(() => {
    void loadConnections()
  }, [loadConnections])

  const sshConnections = useMemo(
    () => connections.filter((item) => item.type === 'ssh'),
    [connections]
  )

  useEffect(() => {
    if (!sshConnections.some((item) => item.id === connectionId)) {
      setConnectionId(sshConnections[0]?.id ?? '')
    }
  }, [sshConnections, connectionId])

  const destination = useUiStore(s => s.destination)
  useEffect(() => {
    if (destination?.section !== 'policy' || scanning || executing) return
    const p = destination.policy
    if (!sshConnections.some(c => c.id === p.connectionId)) return
    setConnectionId(p.connectionId)
    setRootsText(p.roots.join('\n'))
    setMaxDepth(p.maxDepth ?? 3)
    setActiveMinutes(p.activeMinutes ?? 60)
    setGrowthDays(p.growthDays ?? 7)
    setLogRetentionDays(p.logRetentionDays ?? 7)
    setArchiveRetentionDays(p.archiveRetentionDays ?? 30)
    setLargeFileMb(p.largeFileMb ?? 512)
    setLargeFileAgeDays(p.largeFileAgeDays ?? 7)
    setReport(null)
    setSelected(new Set())
    setPreview(null)
    setResult(null)
    setConfirmedName('')
    useUiStore.getState().setView('storage')
  }, [destination, sshConnections, scanning, executing])

  const scanParams = useCallback(
    () => ({
      connectionId,
      roots: parseRoots(rootsText),
      maxDepth,
      activeMinutes,
      growthDays,
      logRetentionDays,
      archiveRetentionDays,
      largeFileMb,
      largeFileAgeDays
    }),
    [
      connectionId,
      rootsText,
      maxDepth,
      activeMinutes,
      growthDays,
      logRetentionDays,
      archiveRetentionDays,
      largeFileMb,
      largeFileAgeDays
    ]
  )

  const scan = useCallback(async () => {
    setError(null)
    setResult(null)
    setPreview(null)
    setSelected(new Set())
    const params = scanParams()
    if (!params.connectionId) {
      setError('请选择 SSH 连接')
      return
    }
    if (params.roots.length === 0) {
      setError('请填写至少一个扫描目录')
      return
    }
    setScanning(true)
    try {
      setReport(await window.api.storage.scan(params))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setScanning(false)
    }
  }, [scanParams])

  function toggle(path: string): void {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  function toggleAll(): void {
    if (!report) return
    const all = report.candidates.every((item) => selected.has(item.path))
    setSelected(all ? new Set() : new Set(report.candidates.map((item) => item.path)))
  }

  async function prepareCleanup(): Promise<void> {
    if (!report || selected.size === 0) return
    setError(null)
    setResult(null)
    setPreparing(true)
    try {
      const next = await window.api.storage.prepareCleanup({
        ...scanParams(),
        roots: report.roots.map((item) => item.path),
        paths: [...selected]
      })
      setPreview(next)
      setConfirmedName('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPreparing(false)
    }
  }

  async function executeCleanup(): Promise<void> {
    if (!preview) return
    if (preview.env === 'prod' && confirmedName !== preview.connectionName) return
    setError(null)
    setExecuting(true)
    try {
      const next = await window.api.storage.executeCleanup({
        cleanupId: preview.cleanupId,
        ...(preview.env === 'prod' ? { confirmedName } : {})
      })
      setResult(next)
      setPreview(null)
      setSelected(new Set())
      if (next.recheck) setReport(next.recheck)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setExecuting(false)
    }
  }

  const selectedBytes = useMemo(() => {
    if (!report) return 0
    return report.candidates
      .filter((item) => selected.has(item.path))
      .reduce((sum, item) => sum + item.size, 0)
  }, [report, selected])

  const busy = scanning || preparing || executing
  const allSelected =
    Boolean(report && report.candidates.length > 0) &&
    report!.candidates.every((item) => selected.has(item.path))

  return (
    <div className="mx-auto w-full max-w-[1180px] p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="brand-tile h-11 w-11 rounded-2xl">
            <HardDrive size={18} />
          </span>
          <div>
            <h1 className="text-page-title text-ink">存储治理</h1>
            <p className="mt-0.5 text-[12px] text-muted">
              只读盘点目录与增长，按有限规则列出清理候选；勾选后预览并审批执行，执行后复查。活跃文件与受保护数据不会进入候选。
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void scan()}
          disabled={busy}
          className="btn btn-secondary h-8 px-3 text-[12px]"
        >
          {scanning ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
          扫描
        </button>
      </header>

      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-[12px] text-danger">
          <AlertCircle size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-all">{error}</span>
        </div>
      )}

      <section className="mt-4 rounded-2xl border border-line bg-panel p-3 shadow-[var(--app-shadow-card)]">
        <div className="grid gap-3 lg:grid-cols-[280px_minmax(0,1fr)]">
          <div className="space-y-2.5">
            <label className="block">
              <span className="mb-1 block text-[12px] text-muted">SSH 连接</span>
              <select
                value={connectionId}
                onChange={(event) => setConnectionId(event.target.value)}
                disabled={busy}
                className="field h-8 text-[12px]"
              >
                {sshConnections.length === 0 ? <option value="">无可用 SSH 连接</option> : null}
                {sshConnections.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.host}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[12px] text-muted">扫描目录（每行一个绝对路径）</span>
              <textarea
                value={rootsText}
                onChange={(event) => setRootsText(event.target.value)}
                disabled={busy}
                rows={3}
                placeholder="/var/log"
                className="field min-h-[72px] resize-y py-1.5 font-mono text-[12px]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <NumberField label="扫描深度" value={maxDepth} min={1} max={5} onChange={setMaxDepth} disabled={busy} />
            <NumberField
              label="活跃窗口（分钟）"
              value={activeMinutes}
              min={10}
              max={1440}
              onChange={setActiveMinutes}
              disabled={busy}
            />
            <NumberField label="增长窗口（天）" value={growthDays} min={1} max={30} onChange={setGrowthDays} disabled={busy} />
            <NumberField
              label="日志保留（天）"
              value={logRetentionDays}
              min={1}
              max={365}
              onChange={setLogRetentionDays}
              disabled={busy}
            />
            <NumberField
              label="制品保留（天）"
              value={archiveRetentionDays}
              min={1}
              max={365}
              onChange={setArchiveRetentionDays}
              disabled={busy}
            />
            <NumberField
              label="大文件阈值（MB）"
              value={largeFileMb}
              min={1}
              max={102400}
              onChange={setLargeFileMb}
              disabled={busy}
            />
            <NumberField
              label="大文件保留（天）"
              value={largeFileAgeDays}
              min={1}
              max={365}
              onChange={setLargeFileAgeDays}
              disabled={busy}
            />
          </div>
        </div>
      </section>

      {!report && (
        <section className="mt-5 flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-panel/60 px-6 py-12 text-center">
          {scanning ? (
            <>
              <Loader2 size={18} className="animate-spin text-muted" />
              <p className="mt-3 text-[12px] text-muted">正在通过 SSH 只读采集目录…</p>
            </>
          ) : (
            <>
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-panel-soft text-muted">
                <ShieldAlert size={18} />
              </span>
              <p className="mt-3 text-[12px] font-medium text-ink">尚未扫描</p>
              <p className="mt-1 max-w-sm text-[12px] leading-4 text-muted">
                选择 SSH 连接与目录后点击扫描。报告只在内存中生成，不会自动清理任何文件。
              </p>
            </>
          )}
        </section>
      )}

      {report && (
        <div className="mt-5 space-y-4">
          <section
            className={`rounded-xl border px-4 py-3 ${
              report.summary.failedRoots > 0
                ? 'border-danger/25 bg-danger/10 text-danger'
                : report.warnings.length > 0
                  ? 'border-warn/25 bg-warn/10 text-warn'
                  : 'border-success/25 bg-success/10 text-success'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`chip ${
                  report.summary.failedRoots > 0 ? 'chip-danger' : report.warnings.length > 0 ? 'chip-warn' : 'chip-success'
                }`}
              >
                {report.summary.failedRoots > 0 ? '扫描失败' : report.warnings.length > 0 ? '扫描不完整' : '扫描完成'}
              </span>
              <span className="min-w-0 flex-1 text-[12px] font-medium">{report.headline}</span>
            </div>
            <p className="mt-1 text-[11px] opacity-80">
              {report.connectionName}（{report.env}）· 生成于 {formatTime(report.generatedAt)} · 扫描{' '}
              {report.summary.fileCount} 个文件 · 近 {growthDays} 天修改 {report.summary.recentFileCount} 个，
              约 {formatBytes(report.summary.recentBytes)}
            </p>
          </section>

          {report.warnings.length > 0 && (
            <section className="rounded-xl border border-warn/25 bg-warn/10 p-3">
              <p className="text-[12px] font-medium text-warn">采集警告</p>
              <ul className="mt-1 space-y-0.5">
                {report.warnings.map((item) => (
                  <li key={item} className="break-all text-[11px] leading-4 text-warn">
                    {item}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
            <div className="border-b border-line px-4 py-3">
              <h2 className="text-[14px] font-semibold text-ink">目录采集</h2>
              <p className="mt-0.5 text-[12px] text-muted">失败与截断单独标记，不视为没有可清理内容</p>
            </div>
            <div className="overflow-x-auto p-3">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr>
                    {['目录', '状态', '总量', '文件', '软链接', '活跃/受保护', `近 ${growthDays} 天`, '错误'].map(
                      (column) => (
                        <th
                          key={column}
                          className="whitespace-nowrap border-b border-line px-2 py-1.5 text-left font-medium text-muted"
                        >
                          {column}
                        </th>
                      )
                    )}
                  </tr>
                </thead>
                <tbody>
                  {report.roots.map((root) => (
                    <tr key={root.path} className="hover:bg-panel-soft/60">
                      <td className="max-w-[260px] break-all border-b border-line/50 px-2 py-1 font-mono text-ink">
                        {root.path}
                      </td>
                      <td className="whitespace-nowrap border-b border-line/50 px-2 py-1">
                        <span className={`chip ${ROOT_STATUS[root.status].chip}`}>
                          {ROOT_STATUS[root.status].label}
                        </span>
                      </td>
                      <td className="whitespace-nowrap border-b border-line/50 px-2 py-1 font-mono text-ink">
                        {root.totalBytes === null ? '—' : formatBytes(root.totalBytes)}
                      </td>
                      <td className="border-b border-line/50 px-2 py-1 font-mono text-ink">{root.fileCount}</td>
                      <td className="border-b border-line/50 px-2 py-1 font-mono text-muted">{root.symlinkCount}</td>
                      <td className="whitespace-nowrap border-b border-line/50 px-2 py-1 font-mono text-muted">
                        {root.activeCount} / {root.protectedCount}
                      </td>
                      <td className="whitespace-nowrap border-b border-line/50 px-2 py-1 font-mono text-muted">
                        {formatBytes(root.recentBytes)}
                      </td>
                      <td className="max-w-[260px] break-all border-b border-line/50 px-2 py-1 text-danger">
                        {root.error ?? (root.truncated ? '输出已截断' : '')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-2xl border border-line bg-panel p-3">
            <p className="text-[12px] font-medium text-ink">保留规则</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              {report.rules.map((rule) => (
                <div key={rule.id} className="rounded-lg border border-line bg-canvas/40 p-2.5">
                  <p className="text-[12px] font-medium text-ink">{rule.label}</p>
                  <p className="mt-1 break-all font-mono text-[11px] leading-4 text-muted">
                    {rule.patterns.join('、')}
                  </p>
                  <p className="mt-1 text-[11px] leading-4 text-muted">
                    保留 {rule.olderThanDays} 天 · 最小 {formatBytes(rule.minSizeBytes)}
                  </p>
                  <p className="mt-1 text-[11px] leading-4 text-muted/80">{rule.description}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div>
                <h2 className="text-[14px] font-semibold text-ink">清理候选</h2>
                <p className="mt-0.5 text-[12px] text-muted">
                  共 {report.summary.candidateCount} 个，预计可释放{' '}
                  {formatBytes(report.summary.candidateBytes)}
                  {report.summary.hiddenCandidates > 0
                    ? `；列表显示前 ${report.summary.displayedCandidates} 个`
                    : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <button type="button" onClick={toggleAll} disabled={busy} className="btn btn-ghost h-7 px-2 text-[12px]">
                  {allSelected ? '清空选择' : '全选'}
                </button>
                <span className="chip">
                  已选 {selected.size} 个 · {formatBytes(selectedBytes)}
                </span>
                <button
                  type="button"
                  onClick={() => void prepareCleanup()}
                  disabled={busy || selected.size === 0}
                  className="btn btn-primary h-7 px-2 text-[12px]"
                >
                  {preparing ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                  准备清理
                </button>
              </div>
            </div>
            <div className="overflow-x-auto p-3">
              {report.candidates.length === 0 ? (
                <p className="px-1 py-6 text-center text-[12px] text-muted">
                  没有符合保留规则的候选；采集失败或截断时请以警告为准。
                </p>
              ) : (
                <table className="w-full border-collapse text-[12px]">
                  <thead>
                    <tr>
                      <th className="w-8 border-b border-line px-2 py-1.5" />
                      {['路径', '大小', '修改时间', '规则', '说明'].map((column) => (
                        <th
                          key={column}
                          className="whitespace-nowrap border-b border-line px-2 py-1.5 text-left font-medium text-muted"
                        >
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.candidates.map((item) => (
                      <tr key={item.path} className="hover:bg-panel-soft/60">
                        <td className="border-b border-line/50 px-2 py-1">
                          <input
                            type="checkbox"
                            checked={selected.has(item.path)}
                            onChange={() => toggle(item.path)}
                            disabled={busy}
                            aria-label={`选择 ${item.path}`}
                          />
                        </td>
                        <td className="max-w-[360px] break-all border-b border-line/50 px-2 py-1 font-mono text-ink">
                          {item.path}
                        </td>
                        <td className="whitespace-nowrap border-b border-line/50 px-2 py-1 font-mono text-ink">
                          {formatBytes(item.size)}
                        </td>
                        <td className="whitespace-nowrap border-b border-line/50 px-2 py-1 text-muted">
                          {formatTime(item.modifiedAt)}（{item.ageDays} 天）
                        </td>
                        <td className="whitespace-nowrap border-b border-line/50 px-2 py-1 text-muted">
                          {item.ruleLabel}
                        </td>
                        <td className="max-w-[260px] border-b border-line/50 px-2 py-1 text-[11px] leading-4 text-muted">
                          {item.reason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          {preview && (
            <section className="rounded-xl border border-brand/30 bg-brand-soft/40 shadow-[var(--app-shadow-card)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-brand/20 px-4 py-3">
                <div>
                  <h2 className="text-[14px] font-semibold text-ink">清理预览</h2>
                  <p className="mt-0.5 text-[12px] text-muted">
                    {preview.connectionName}（{preview.env}）· 将删除 {preview.targets.length} 个文件 · 合计{' '}
                    {formatBytes(preview.totalBytes)} · 预览 {formatTime(preview.expiresAt)} 过期
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPreview(null)
                    setConfirmedName('')
                  }}
                  disabled={executing}
                  className="btn btn-ghost h-7 px-2 text-[12px]"
                >
                  取消
                </button>
              </div>

              <div className="space-y-3 p-3">
                {preview.rejected.length > 0 && (
                  <div className="rounded-lg border border-warn/25 bg-warn/10 p-2.5">
                    <p className="text-[12px] font-medium text-warn">未通过检查（不会删除）</p>
                    <ul className="mt-1 space-y-0.5">
                      {preview.rejected.map((item) => (
                        <li key={`${item.path}-${item.reason}`} className="break-all text-[11px] leading-4 text-warn">
                          {item.path}：{item.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div>
                  <p className="text-[12px] font-medium text-ink">清理脚本</p>
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-canvas px-2.5 py-2 font-mono text-[11px] leading-4 text-ink">
                    {preview.script || '没有可执行的目标'}
                  </pre>
                </div>

                {preview.env === 'prod' && (
                  <label className="block">
                    <span className="mb-1 block text-[12px] text-muted">
                      生产环境确认：输入连接名「{preview.connectionName}」
                    </span>
                    <input
                      value={confirmedName}
                      onChange={(event) => setConfirmedName(event.target.value)}
                      disabled={executing}
                      className="field h-8 text-[12px]"
                    />
                  </label>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void executeCleanup()}
                    disabled={
                      executing ||
                      preview.targets.length === 0 ||
                      (preview.env === 'prod' && confirmedName !== preview.connectionName)
                    }
                    className="btn btn-danger h-8 px-3 text-[12px]"
                  >
                    {executing ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                    执行清理
                  </button>
                  <p className="text-[11px] text-muted">
                    只删除预览中的文件；逐项失败或跳过会单独显示，执行后自动复查。
                  </p>
                </div>
              </div>
            </section>
          )}

          {result && (
            <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
                <div>
                  <h2 className="text-[14px] font-semibold text-ink">执行结果</h2>
                  <p className="mt-0.5 text-[12px] text-muted">{result.note}</p>
                </div>
                <span className={`chip ${CLEANUP_STATUS[result.status].chip}`}>
                  {CLEANUP_STATUS[result.status].label}
                </span>
              </div>
              <div className="grid gap-2 p-3 sm:grid-cols-4">
                {[
                  ['删除', `${result.removedCount} 个 / ${formatBytes(result.removedBytes)}`],
                  ['跳过', `${result.skippedCount} 个`],
                  ['失败', `${result.failedCount} 个`],
                  ['退出码', result.exitCode === null ? '未知' : String(result.exitCode)]
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-line bg-canvas/40 p-2.5">
                    <p className="text-[11px] text-muted">{label}</p>
                    <p className="mt-0.5 font-mono text-[12px] text-ink">{value}</p>
                  </div>
                ))}
              </div>
              {result.results.length > 0 && (
                <div className="max-h-64 overflow-auto border-t border-line px-3 py-2">
                  {result.results.map((item) => (
                    <div
                      key={`${item.path}-${item.status}`}
                      className="flex items-start gap-2 border-b border-line/40 py-1 last:border-b-0"
                    >
                      <span
                        className={`chip shrink-0 ${
                          item.status === 'removed'
                            ? 'chip-success'
                            : item.status === 'skipped'
                              ? 'chip-warn'
                              : 'chip-danger'
                        }`}
                      >
                        {item.status === 'removed' ? '已删除' : item.status === 'skipped' ? '跳过' : '失败'}
                      </span>
                      <span className="min-w-0 flex-1 break-all font-mono text-[11px] leading-4 text-ink">
                        {item.path}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-muted">{formatBytes(item.size)}</span>
                      {item.message && (
                        <span className="shrink-0 text-[11px] text-muted">{item.message}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <div className="border-t border-line px-4 py-2 text-[11px] text-muted">
                {result.recheck ? (
                  <>
                    复查：{result.recheck.headline}；剩余候选 {result.recheck.summary.candidateCount} 个，预计可释放{' '}
                    {formatBytes(result.recheck.summary.candidateBytes)}。
                  </>
                ) : (
                  <span className="text-danger">
                    复查失败：{result.recheckError ?? '未获得复查结果'}，请人工核对目录状态。
                  </span>
                )}
              </div>
            </section>
          )}

          {result?.status === 'succeeded' && result.recheck && (
            <div className="flex items-center gap-2 rounded-lg border border-success/25 bg-success/10 px-3 py-2 text-[12px] text-success">
              <CheckCircle2 size={12} className="shrink-0" />
              <span>清理完成，复查已更新候选列表。</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
