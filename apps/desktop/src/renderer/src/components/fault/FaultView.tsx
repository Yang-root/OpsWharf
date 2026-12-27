import { useUiStore } from '../../stores/ui.store'
import { FaultAnalysis } from './FaultAnalysis'
import { ProgressLine } from '../common/TaskProgress'
import { countProgress } from '@shared/task-progress'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  Clock,
  FileText,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Server,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Square,
  Stethoscope,
  Wrench,
  X,
  XCircle
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  ConnectionSummary,
  DockerContainerInfo,
  FaultEventDetail,
  FaultEventStatus,
  FaultEvidenceItem,
  FaultFinding,
  FaultPolicy,
  FaultRecoveryPreview,
  FaultSeverity,
  FaultVerification
} from '@shared/api'
import { confirmAction, notify } from '../../lib/feedback'
import { useConnectionStore } from '../../stores/connection.store'
import { useFaultStore, type FaultCreateRequest } from '../../stores/fault.store'
import { PostmortemDialog } from './PostmortemDialog'

type FaultFindingsKind = FaultFinding['kind']

const STATUS_META: Record<FaultEventStatus, { label: string; className: string }> = {
  open: { label: '待诊断', className: 'text-muted' },
  diagnosing: { label: '诊断中', className: 'text-brand' },
  'waiting-confirm': { label: '待确认', className: 'text-warn' },
  recovering: { label: '恢复中', className: 'text-brand' },
  verifying: { label: '验证中', className: 'text-brand' },
  recovered: { label: '已恢复', className: 'text-success' },
  failed: { label: '未恢复', className: 'text-danger' },
  stopped: { label: '已停止', className: 'text-warn' },
  interrupted: { label: '已中断', className: 'text-warn' }
}

const SOURCE_LABEL: Record<string, string> = {
  manual: '手动',
  deploy: '部署失败',
  monitor: '健康观察',
  inspection: '巡检'
}

const SEVERITY_META: Record<FaultSeverity, { label: string; badge: string }> = {
  critical: { label: '严重', badge: 'bg-danger/10 text-danger' },
  warning: { label: '警告', badge: 'bg-warn/10 text-warn' },
  info: { label: '提示', badge: 'bg-panel-soft text-muted' }
}

const EVIDENCE_STATUS_META: Record<FaultEvidenceItem['status'], { label: string; className: string }> = {
  ok: { label: '已采集', className: 'text-success' },
  failed: { label: '采集失败', className: 'text-danger' },
  denied: { label: '权限不足', className: 'text-danger' },
  skipped: { label: '跳过', className: 'text-muted' }
}

const KIND_META: Record<FaultFindingsKind, string> = {
  confirmed: '已确认',
  suspected: '推测',
  pending: '待验证'
}

const ENV_LABEL: Record<string, string> = { prod: '生产', test: '测试', local: '本地' }

function formatTime(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function StepIcon({ status }: { status: FaultDetailStepStatus }) {
  if (status === 'succeeded') return <CheckCircle2 size={13} className="text-success" />
  if (status === 'failed') return <XCircle size={13} className="text-danger" />
  if (status === 'running') return <Loader2 size={13} className="animate-spin text-brand" />
  if (status === 'skipped') return <CircleDashed size={13} className="text-muted/50" />
  return <CircleDashed size={13} className="text-muted/40" />
}

type FaultDetailStepStatus = FaultEventDetail['timeline'][number]['status']

function FindingGroup({ kind, items }: { kind: FaultFindingsKind; items: FaultFinding[] }) {
  if (items.length === 0) return null
  return (
    <div>
      <p className="mb-1 text-[11px] font-medium text-muted">{KIND_META[kind]}</p>
      <div className="grid gap-1.5">
        {items.map((item) => (
          <div
            key={item.id}
            className={`rounded-lg border px-3 py-2 ${
              item.severity === 'critical'
                ? 'border-danger/30 bg-danger/5'
                : item.severity === 'warning'
                  ? 'border-warn/30 bg-warn/5'
                  : 'border-line bg-panel-soft/40'
            }`}
          >
            <div className="flex items-center gap-2">
              <span className={`text-[12px] font-medium ${item.severity === 'critical' ? 'text-danger' : item.severity === 'warning' ? 'text-warn' : 'text-ink'}`}>
                {item.title}
              </span>
              <span className={`chip ${SEVERITY_META[item.severity].badge}`}>
                {SEVERITY_META[item.severity].label}
              </span>
            </div>
            <p className="mt-1 text-[12px] leading-5 text-muted">{item.detail}</p>
          </div>
        ))}
      </div>
    </div>
  )
}

function EvidenceList({ evidence }: { evidence: FaultEvidenceItem[] }) {
  if (evidence.length === 0) {
    return <p className="text-[12px] text-muted">尚未采集证据。</p>
  }
  return (
    <div className="grid gap-1.5">
      {evidence.map((item) => (
        <details key={item.id} className="rounded-xl border border-line bg-panel-soft/30">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
              {item.title}
            </span>
            <span className={`text-[11px] ${EVIDENCE_STATUS_META[item.status].className}`}>
              {EVIDENCE_STATUS_META[item.status].label}
            </span>
            <ChevronDown size={12} className="text-muted" />
          </summary>
          <div className="border-t border-line px-3 py-2">
            <p className="text-[12px] text-ink">{item.summary}</p>
            {item.error && (
              <p className="mt-1 break-words text-[12px] text-danger">{item.error}</p>
            )}
            <p className="mt-1 text-[11px] text-muted">
              {item.source} · {formatTime(item.collectedAt)}
            </p>
            {item.detail && (
              <pre className="mt-1.5 max-h-52 overflow-auto whitespace-pre-wrap break-all rounded border border-line bg-canvas px-2 py-1.5 font-mono text-[11px] leading-4 text-ink">
                {item.detail}
              </pre>
            )}
          </div>
        </details>
      ))}
    </div>
  )
}

function VerificationView({ verification }: { verification: FaultVerification }) {
  const resultLabel =
    verification.result === null && verification.attempts === 0
      ? '未开始'
      : verification.result === 'recovered'
        ? '已恢复'
        : verification.result === 'not-recovered'
          ? '未恢复'
          : verification.result === 'uncertain'
            ? '结果不确定'
            : verification.result === 'stopped'
              ? '已停止'
              : '验证中'
  return (
    <div className="rounded-xl border border-line bg-panel-soft/30 px-3 py-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">验证：{resultLabel}</span>
        <span className="text-muted">
          窗口 {Math.round(verification.windowMs / 1000)} 秒 · 轮询 {Math.round(verification.intervalMs / 1000)} 秒 · 已探测 {verification.attempts} 次
        </span>
      </div>
      <p className="mt-1 text-muted">
        {verification.detail || '尚未开始验证'}
        {verification.lastProbeAt ? ` · 最近 ${formatTime(verification.lastProbeAt)}` : ''}
      </p>
    </div>
  )
}

function RecoveryCard({
  preview,
  busy,
  onConfirm,
  onCancel
}: {
  preview: FaultRecoveryPreview
  busy: boolean
  onConfirm: (confirmedName?: string) => void
  onCancel: () => void
}) {
  const [confirmedName, setConfirmedName] = useState('')
  const prod = preview.env === 'prod'
  const nameMatches = !prod || confirmedName.trim() === preview.connectionName
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const expiresIn = Math.max(0, Math.ceil((Date.parse(preview.expiresAt) - now) / 1000))
  const expired = expiresIn <= 0

  return (
    <div className="rounded-lg border border-warn/40 bg-warn/5 p-3">
      <div className="flex items-center gap-2">
        <Wrench size={13} className="text-warn" />
        <span className="text-[12px] font-medium text-ink">恢复预览</span>
        <span className="ml-auto text-[11px] text-muted">
          {expired ? '已过期，请重新生成' : `${expiresIn} 秒后过期`}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-[76px_1fr] gap-x-2 gap-y-1 text-[12px]">
        <dt className="text-muted">连接</dt>
        <dd className="text-ink">
          {preview.connectionName} · {ENV_LABEL[preview.env] ?? preview.env}
        </dd>
        <dt className="text-muted">容器</dt>
        <dd className="min-w-0 truncate text-ink" title={preview.plan.containerName}>
          {preview.plan.containerName}
          <span className="ml-1 font-mono text-[11px] text-muted">
            {preview.plan.containerId.slice(0, 12)}
          </span>
        </dd>
        <dt className="text-muted">动作</dt>
        <dd className="text-ink">重启（restart）</dd>
        <dt className="text-muted">次数</dt>
        <dd className="text-ink">今日剩余 {preview.plan.remainingToday} 次</dd>
        <dt className="text-muted">证据哈希</dt>
        <dd className="font-mono text-[11px] text-muted">{preview.evidenceHash.slice(0, 16)}</dd>
      </dl>
      {preview.plan.warnings.length > 0 && (
        <ul className="mt-2 grid gap-1">
          {preview.plan.warnings.map((warning) => (
            <li key={warning} className="flex items-start gap-1.5 text-[12px] text-warn">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              {warning}
            </li>
          ))}
        </ul>
      )}
      {prod && (
        <label className="mt-2 block">
          <span className="mb-1 block text-[11px] text-danger">
            生产连接：输入连接名「{preview.connectionName}」确认
          </span>
          <input
            className="field"
            value={confirmedName}
            onChange={(event) => setConfirmedName(event.target.value)}
            placeholder={preview.connectionName}
          />
        </label>
      )}
      <p className="mt-2 text-[11px] text-muted">
        提交重启前扣除一次额度，执行失败也会进入冷却。健康验证通过后才标记为已恢复。
      </p>
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" className="btn btn-secondary h-7 text-[12px]" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="btn btn-primary h-7 text-[12px]"
          disabled={busy || expired || !nameMatches}
          onClick={() => onConfirm(prod ? confirmedName.trim() : undefined)}
        >
          {busy ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
          确认恢复
        </button>
      </div>
    </div>
  )
}

function HostCheckOption({ checked, change, disabled }: {
  checked: boolean
  change: (checked: boolean) => void
  disabled: boolean
}) {
  return <label className="flex items-center gap-1.5 text-[12px] text-muted">
    <input type="checkbox" checked={checked} disabled={disabled}
      onChange={event => change(event.target.checked)} />
    主机诊断
  </label>
}

function CreateEventDialog({
  request,
  onClose
}: {
  request: FaultCreateRequest
  onClose: () => void
}) {
  const connections = useConnectionStore((state) => state.items)
  const busy = useFaultStore((state) => state.busy)
  const create = useFaultStore((state) => state.create)
  const storeError = useFaultStore((state) => state.error)
  const clearError = useFaultStore((state) => state.clearError)
  const sshConnections = useMemo(
    () => connections.filter((item) => item.type === 'ssh'),
    [connections]
  )
  const [connectionId, setConnectionId] = useState(request.connectionId ?? '')
  const [runPlaybook, setRunPlaybook] = useState(false)
  const [containers, setContainers] = useState<DockerContainerInfo[]>([])
  const [containerId, setContainerId] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    clearError()
  }, [clearError])

  useEffect(() => {
    if (!connectionId) return
    let cancelled = false
    setLoading(true)
    setError('')
    window.api.docker
      .overview({ connectionId })
      .then((overview) => {
        if (cancelled) return
        const list = request.project
          ? overview.containers.filter((item) => item.project === request.project)
          : overview.containers
        setContainers(list)
        setContainerId(list[0]?.id ?? '')
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : '读取容器失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [connectionId, request.project])

  async function submit(): Promise<void> {
    if (!connectionId || !containerId) return
    const event = await create({
      connectionId,
      containerId,
      source: 'manual',
      note: request.project ? `从部署失败记录发起（项目 ${request.project}）` : '从故障处理视图发起'
    }, runPlaybook)
    if (event) onClose()
  }

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog-panel w-[520px] max-w-full"
        role="dialog"
        aria-modal="true"
        aria-label="新建故障事件"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">新建故障事件</h2>
            <p className="mt-0.5 text-[12px] text-muted">
              选择 SSH 连接与容器；建立后会自动采集证据并判定。
            </p>
          </div>
          <button type="button" className="icon-btn -mr-1 -mt-1" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>
        <div className="grid gap-3 px-5 py-4">
          <label className="grid gap-1">
            <span className="text-[11px] text-muted">SSH 连接</span>
            <select
              className="field"
              value={connectionId}
              onChange={(event) => {
                setConnectionId(event.target.value)
                setRunPlaybook(false)
                setContainers([])
                setContainerId('')
              }}
            >
              <option value="">请选择连接</option>
              {sshConnections.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}（{ENV_LABEL[item.env] ?? item.env}）
                </option>
              ))}
            </select>
          </label>

          <label className="grid gap-1">
            <span className="text-[11px] text-muted">
              容器
              {request.project ? `（项目 ${request.project}）` : ''}
            </span>
            <select
              className="field"
              value={containerId}
              disabled={!connectionId || loading}
              onChange={(event) => setContainerId(event.target.value)}
            >
              <option value="">{loading ? '读取容器中…' : '请选择容器'}</option>
              {containers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.state}
                  {item.project ? ` · ${item.project}` : ''}
                </option>
              ))}
            </select>
          </label>

          <div className="space-y-1">
            <HostCheckOption checked={runPlaybook} change={setRunPlaybook} disabled={busy || !connectionId} />
            <p className="text-[11px] leading-5 text-muted">默认分析容器日志和主机指标。勾选后复用本次取证读取系统与认证日志，不追加写操作；命中已有处理中事件只查看，不重复诊断。</p>
          </div>
          {error && <p className="text-[12px] text-danger">{error}</p>}
          {!error && storeError && <p className="text-[12px] text-danger">{storeError}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !connectionId || !containerId}
            onClick={() => void submit()}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
            建立并诊断
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

function PolicyDialog({
  onClose,
  initialConnectionId
}: {
  onClose: () => void
  initialConnectionId?: string
}) {
  const connections = useConnectionStore((state) => state.items)
  const policies = useFaultStore((state) => state.policies)
  const busy = useFaultStore((state) => state.busy)
  const savePolicy = useFaultStore((state) => state.savePolicy)
  const removePolicy = useFaultStore((state) => state.removePolicy)
  const sshConnections = useMemo(
    () => connections.filter((item) => item.type === 'ssh'),
    [connections]
  )
  const [connectionId, setConnectionId] = useState(initialConnectionId ?? '')
  const [containers, setContainers] = useState<DockerContainerInfo[]>([])
  const [targets, setTargets] = useState<Set<string>>(new Set())
  const [enabled, setEnabled] = useState(true)
  const [healthType, setHealthType] = useState<'compose' | 'http'>('compose')
  const [url, setUrl] = useState('http://127.0.0.1/health')
  const [intervalSec, setIntervalSec] = useState(30)
  const [threshold, setThreshold] = useState(3)
  const [windowSec, setWindowSec] = useState(60)
  const [pollSec, setPollSec] = useState(3)
  const [autoRecover, setAutoRecover] = useState(false)
  const [cooldownMin, setCooldownMin] = useState(10)
  const [maxPerDay, setMaxPerDay] = useState(3)
  const [confirmedName, setConfirmedName] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const storeError = useFaultStore((state) => state.error)
  const clearError = useFaultStore((state) => state.clearError)

  useEffect(() => {
    clearError()
  }, [clearError])

  const connection: ConnectionSummary | undefined = useMemo(
    () => connections.find((item) => item.id === connectionId),
    [connections, connectionId]
  )
  const existing: FaultPolicy | undefined = useMemo(
    () => policies.find((item) => item.connectionId === connectionId),
    [policies, connectionId]
  )

  // 连接暂时读不到容器时，仍把已保存的目标列出来，避免看起来策略内容丢失
  const targetRows = useMemo<
    Array<{ id: string; name: string; state: string; missing: boolean }>
  >(() => {
    const rows: Array<{ id: string; name: string; state: string; missing: boolean }> =
      containers.map((item) => ({
        id: item.id,
        name: item.name,
        state: item.state,
        missing: false
      }))
    for (const item of existing?.targets ?? []) {
      if (!rows.some((row) => row.id === item.containerId)) {
        rows.push({ id: item.containerId, name: item.containerName, state: '当前不可见', missing: true })
      }
    }
    return rows
  }, [containers, existing])

  // 切换连接时回填已有策略
  useEffect(() => {
    if (!connectionId) return
    setEnabled(existing?.enabled ?? true)
    setHealthType(existing?.health.type ?? 'compose')
    setUrl(existing?.health.url ?? 'http://127.0.0.1/health')
    setIntervalSec(existing?.health.intervalSec ?? 30)
    setThreshold(existing?.health.failureThreshold ?? 3)
    setWindowSec(existing?.health.windowSec ?? 60)
    setPollSec(existing?.health.pollSec ?? 3)
    setAutoRecover(existing?.autoRecover ?? false)
    setCooldownMin(existing?.cooldownMin ?? 10)
    setMaxPerDay(existing?.maxPerDay ?? 3)
    setConfirmedName('')
    setTargets(new Set(existing?.targets.map((item) => item.containerId) ?? []))
    setError('')
  }, [connectionId, existing])

  useEffect(() => {
    if (!connectionId) {
      setContainers([])
      return
    }
    let cancelled = false
    setLoading(true)
    window.api.docker
      .overview({ connectionId })
      .then((overview) => {
        if (!cancelled) setContainers(overview.containers)
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : '读取容器失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [connectionId])

  async function submit(): Promise<void> {
    if (!connectionId) return
    const selected = targetRows.filter((item) => targets.has(item.id))
    if (selected.length === 0) {
      setError('至少选择一个容器')
      return
    }
    const ok = await savePolicy({
      ...(existing ? { id: existing.id } : {}),
      connectionId,
      enabled,
      targets: selected.map((item) => ({ containerId: item.id, containerName: item.name })),
      health: {
        type: healthType,
        ...(healthType === 'http' ? { url } : {}),
        intervalSec,
        failureThreshold: threshold,
        windowSec,
        pollSec
      },
      autoRecover,
      cooldownMin,
      maxPerDay,
      ...(connection?.env === 'prod' ? { confirmedName } : {})
    })
    if (ok) onClose()
  }

  async function remove(): Promise<void> {
    if (!existing) return
    const accepted = await confirmAction({
      title: '删除故障策略',
      message: `删除「${existing.connectionName}」的健康观察策略后，将不再自动建立事件。`,
      confirmLabel: '删除',
      danger: true
    })
    if (!accepted) return
    await removePolicy(existing.id)
    notify('策略已删除')
    onClose()
  }

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog-panel max-h-[86vh] w-[620px] max-w-full overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-label="故障处理策略"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">故障处理策略</h2>
            <p className="mt-0.5 text-[12px] text-muted">
              为 SSH 连接启用健康观察；连续失败达阈值才建立事件。
            </p>
          </div>
          <button type="button" className="icon-btn -mr-1 -mt-1" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="grid gap-3 px-5 py-4">
          <label className="grid gap-1">
            <span className="text-[11px] text-muted">SSH 连接</span>
            <select
              className="field"
              value={connectionId}
              onChange={(event) => setConnectionId(event.target.value)}
            >
              <option value="">请选择连接</option>
              {sshConnections.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}（{ENV_LABEL[item.env] ?? item.env}）
                  {policies.some((policy) => policy.connectionId === item.id) ? ' · 已有策略' : ''}
                </option>
              ))}
            </select>
          </label>

          {connectionId && (
            <>
              <div className="flex items-center gap-2">
                <input
                  id="fault-policy-enabled"
                  type="checkbox"
                  checked={enabled}
                  onChange={(event) => setEnabled(event.target.checked)}
                />
                <label htmlFor="fault-policy-enabled" className="text-[12px] text-ink">
                  启用健康观察
                </label>
              </div>

              <div>
                <p className="mb-1 text-[11px] text-muted">
                  目标容器（{loading ? '读取中…' : `${targetRows.length} 个`}）
                </p>
                <div className="max-h-40 overflow-y-auto rounded-lg border border-line p-2">
                  {targetRows.length === 0 && (
                    <p className="px-1 py-2 text-[12px] text-muted">
                      没有可选择的容器（请确认连接可访问并已启动 Docker）
                    </p>
                  )}
                  {targetRows.map((item) => (
                    <label key={item.id} className="flex items-center gap-2 px-1 py-0.5 text-[12px]">
                      <input
                        type="checkbox"
                        checked={targets.has(item.id)}
                        onChange={(event) => {
                          const next = new Set(targets)
                          if (event.target.checked) next.add(item.id)
                          else next.delete(item.id)
                          setTargets(next)
                        }}
                      />
                      <span className="min-w-0 truncate text-ink">{item.name}</span>
                      <span className="ml-auto shrink-0 text-[11px] text-muted">{item.state}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="grid gap-1">
                  <span className="text-[11px] text-muted">健康信号</span>
                  <select
                    className="field"
                    value={healthType}
                    onChange={(event) => setHealthType(event.target.value as 'compose' | 'http')}
                  >
                    <option value="compose">容器 healthcheck</option>
                    <option value="http">HTTP 探针</option>
                  </select>
                </label>
                <label className="grid gap-1">
                  <span className="text-[11px] text-muted">观察间隔（秒）</span>
                  <input
                    type="number"
                    className="field"
                    min={30}
                    max={3600}
                    value={intervalSec}
                    onChange={(event) => setIntervalSec(Number(event.target.value))}
                  />
                </label>
                {healthType === 'http' && (
                  <label className="col-span-2 grid gap-1">
                    <span className="text-[11px] text-muted">HTTP 探针 URL</span>
                    <input
                      className="field"
                      value={url}
                      onChange={(event) => setUrl(event.target.value)}
                      placeholder="http://127.0.0.1/health"
                    />
                  </label>
                )}
                <label className="grid gap-1">
                  <span className="text-[11px] text-muted">连续失败阈值</span>
                  <input
                    type="number"
                    className="field"
                    min={1}
                    max={10}
                    value={threshold}
                    onChange={(event) => setThreshold(Number(event.target.value))}
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-[11px] text-muted">验证观察窗口（秒）</span>
                  <input
                    type="number"
                    className="field"
                    min={10}
                    max={600}
                    value={windowSec}
                    onChange={(event) => setWindowSec(Number(event.target.value))}
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-[11px] text-muted">验证轮询间隔（秒）</span>
                  <input
                    type="number"
                    className="field"
                    min={1}
                    max={30}
                    value={pollSec}
                    onChange={(event) => setPollSec(Number(event.target.value))}
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-[11px] text-muted">冷却时间（分钟）</span>
                  <input
                    type="number"
                    className="field"
                    min={1}
                    max={1440}
                    value={cooldownMin}
                    onChange={(event) => setCooldownMin(Number(event.target.value))}
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-[11px] text-muted">每日上限</span>
                  <input
                    type="number"
                    className="field"
                    min={1}
                    max={10}
                    value={maxPerDay}
                    onChange={(event) => setMaxPerDay(Number(event.target.value))}
                  />
                </label>
              </div>

              <div>
                <div className="flex items-center gap-2">
                <input
                  id="fault-policy-auto"
                  type="checkbox"
                  checked={autoRecover}
                  onChange={(event) => setAutoRecover(event.target.checked)}
                />
                <label htmlFor="fault-policy-auto" className="text-[12px] text-ink">
                  预授权自动重启一次
                </label>
                </div>
                <p className="ml-5 mt-1 text-[11px] leading-4 text-muted">
                  仅监测和巡检事件可自动执行。有状态风险或证据不足时转人工。人工与自动重启共用当日额度，提交前计次，失败也会冷却。
                </p>
              </div>

              {connection?.env === 'prod' && (
                <label className="grid gap-1">
                  <span className="text-[11px] text-danger">
                    生产连接：输入连接名「{connection.name}」确认
                  </span>
                  <input
                    className="field"
                    value={confirmedName}
                    onChange={(event) => setConfirmedName(event.target.value)}
                    placeholder={connection.name}
                  />
                </label>
              )}
            </>
          )}

          {error && <p className="text-[12px] text-danger">{error}</p>}
          {!error && storeError && <p className="text-[12px] text-danger">{storeError}</p>}
        </div>

        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          {existing && (
            <button type="button" className="btn btn-danger mr-auto" disabled={busy} onClick={() => void remove()}>
              删除策略
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={
              busy ||
              !connectionId ||
              (connection?.env === 'prod' && confirmedName.trim() !== connection.name)
            }
            onClick={() => void submit()}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
            保存策略
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

function EventDetailPanel({ detail }: { detail: FaultEventDetail }) {
  const busy = useFaultStore((state) => state.busy)
  const preview = useFaultStore((state) => state.preview)
  const diagnose = useFaultStore((state) => state.diagnose)
  const prepare = useFaultStore((state) => state.prepare)
  const execute = useFaultStore((state) => state.execute)
  const stop = useFaultStore((state) => state.stop)
  const select = useFaultStore((state) => state.select)
  const clearPreview = useFaultStore((state) => state.clearPreview)

  const [runPlaybook, setRunPlaybook] = useState(false)
  const [postmortemOpen, setPostmortemOpen] = useState(false)
  const active =
    detail.status === 'open' ||
    detail.status === 'diagnosing' ||
    detail.status === 'waiting-confirm' ||
    detail.status === 'recovering' ||
    detail.status === 'verifying'

  async function handleStop(): Promise<void> {
    const accepted = await confirmAction({
      title: '停止故障处理',
      message: '停止后转人工，不会撤回已提交的重启动作。请核对远端状态。',
      confirmLabel: '停止并转人工',
      danger: true
    })
    if (!accepted) return
    await stop('用户主动停止，转人工处理')
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13px] font-semibold text-ink">{detail.title}</span>
            <span className={`chip ${SEVERITY_META[detail.severity].badge}`}>
              {SEVERITY_META[detail.severity].label}
            </span>
            <span className={`text-[12px] ${STATUS_META[detail.status].className}`}>
              {STATUS_META[detail.status].label}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-muted">
            {detail.connectionName} · {ENV_LABEL[detail.env] ?? detail.env} · {SOURCE_LABEL[detail.source] ?? detail.source} · {formatTime(detail.updatedAt)}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {detail.connectionId && <button className="btn btn-secondary" onClick={() =>
            useUiStore.getState().navigate({view:'dashboard',section:'sshCluster',connectionId:detail.connectionId})}>定位关联集群</button>}
          {detail.status === 'open' && (
            <>
              <HostCheckOption checked={runPlaybook} change={setRunPlaybook} disabled={busy} />
              <button
                type="button"
                className="btn btn-primary h-7 text-[12px]"
                disabled={busy}
                onClick={() => void diagnose(runPlaybook)}
              >
                {busy ? <Loader2 size={12} className="animate-spin" /> : <Stethoscope size={12} />}
                诊断
              </button>
            </>
          )}
          {detail.status === 'waiting-confirm' && !preview && (
            <button
              type="button"
              className="btn btn-primary h-7 text-[12px]"
              disabled={busy}
              onClick={() => void prepare()}
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Wrench size={12} />}
              生成恢复预览
            </button>
          )}
          {active && (
            <button
              type="button"
              className="btn btn-danger h-7 text-[12px]"
              disabled={busy}
              onClick={() => void handleStop()}
            >
              <Square size={12} />
              停止转人工
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary h-7 text-[12px]"
            onClick={() => setPostmortemOpen(true)}
          >
            <BookOpen size={12} />
            复盘
          </button>
          <button
            type="button"
            className="icon-btn h-7 w-7"
            aria-label="关闭详情"
            title="关闭详情"
            onClick={() => void select(null)}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <div className="grid gap-4">
          <section className="card px-3 py-2.5">
            <p className="text-[11px] font-medium text-muted">结论</p>
            <p className="mt-1 text-[12px] leading-5 text-ink">
              {detail.conclusion || '尚未完成诊断'}
            </p>
            {detail.handover && (
              <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-warn/30 bg-warn/5 px-2.5 py-2 text-[12px] text-warn">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                {detail.handover}
              </p>
            )}
            {detail.autoRecovered && (
              <p className="mt-2 text-[11px] text-muted">策略已授权自动尝试重启，请以健康验证结果为准。</p>
            )}
          </section>

          <FaultAnalysis evidence={detail.evidence} />

          {preview && preview.eventId === detail.id && detail.status === 'waiting-confirm' && (
            <RecoveryCard
              preview={preview}
              busy={busy}
              onConfirm={(confirmedName) => void execute(confirmedName)}
              onCancel={clearPreview}
            />
          )}

          {detail.findings.length > 0 && (
            <section className="grid gap-2">
              <h3 className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                <FileText size={13} className="text-muted" />
                判定
              </h3>
              <div className="grid gap-3">
                {(['confirmed', 'suspected', 'pending'] as const).map((kind) => (
                  <FindingGroup
                    key={kind}
                    kind={kind}
                    items={detail.findings.filter((item) => item.kind === kind)}
                  />
                ))}
              </div>
            </section>
          )}

          <section>
            <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-ink">
              <Server size={13} className="text-muted" />
              证据
            </h3>
            <EvidenceList evidence={detail.evidence.filter(item => !item.hostCheck)} />
          </section>

          <section>
            <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-ink">
              <Clock size={13} className="text-muted" />
              时间线
            </h3>
            <ProgressLine value={countProgress(detail.timeline, null)} unit="个阶段" />
            <div className="grid gap-1">
              {detail.timeline.map((step) => (
                <div key={step.id} className="flex items-start gap-2 rounded-lg border border-line/70 px-2.5 py-1.5">
                  <StepIcon status={step.status} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[12px] text-ink">{step.label}</span>
                      <span className="text-[11px] text-muted">
                        {formatTime(step.startedAt)}
                        {step.finishedAt ? ` → ${formatTime(step.finishedAt)}` : ''}
                      </span>
                    </div>
                    {step.detail && (
                      <p className="mt-0.5 break-words text-[11px] text-muted">{step.detail}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section>
            <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-ink">
              <ShieldAlert size={13} className="text-muted" />
              验证
            </h3>
            <VerificationView verification={detail.verification} />
          </section>
        </div>
      </div>

      {postmortemOpen && (
        <PostmortemDialog event={detail} onClose={() => setPostmortemOpen(false)} />
      )}
    </div>
  )
}

export function FaultView() {
  const position = useUiStore(s => s.alertPosition)
  const ref = position.trace
  const events = useFaultStore((state) => state.events)
  const selectedId = useFaultStore((state) => state.selectedId)
  const detail = useFaultStore((state) => state.detail)
  const loading = useFaultStore((state) => state.loading)
  const detailLoading = useFaultStore((state) => state.detailLoading)
  const error = useFaultStore((state) => state.error)
  const notice = useFaultStore((state) => state.notice)
  const createRequest = useFaultStore((state) => state.createRequest)
  const clearCreateRequest = useFaultStore((state) => state.clearCreateRequest)
  const clearNotice = useFaultStore((state) => state.clearNotice)
  const load = useFaultStore((state) => state.load)
  const select = useFaultStore((state) => state.select)
  const subscribe = useFaultStore((state) => state.subscribe)
  const requestCreate = useFaultStore((state) => state.requestCreate)
  const policies = useFaultStore((state) => state.policies)
  const removePolicy = useFaultStore((state) => state.removePolicy)

  const [statusFilter, setStatusFilter] = useState<'' | FaultEventStatus>('')
  const [policyOpen, setPolicyOpen] = useState(false)
  const [policyConnectionId, setPolicyConnectionId] = useState('')

  const loadConnections = useConnectionStore((state) => state.load)
  const requested = useUiStore(s => s.destination?.section === 'module' ? s.destination.id : undefined)

  useEffect(() => {
    void load().then(() => {if (requested) void select(requested)})
    void loadConnections()
    return subscribe()
  }, [load, subscribe, loadConnections, requested, select])

  useEffect(() => {
    if (!notice) return
    notify(notice)
    clearNotice()
  }, [notice, clearNotice])

  const visible = useMemo(
    () => (statusFilter ? events.filter((item) => item.status === statusFilter) : events),
    [events, statusFilter]
  )

  const openCreate = useCallback(() => requestCreate({}), [requestCreate])

  async function handleDeletePolicy(policy: FaultPolicy): Promise<void> {
    const accepted = await confirmAction({
      title: '删除故障策略',
      message: `删除「${policy.connectionName}」的健康观察策略后，将不再自动建立事件。`,
      confirmLabel: '删除',
      danger: true
    })
    if (!accepted) return
    await removePolicy(policy.id)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-line bg-panel px-4 py-2.5">
        {ref?.section === 'fault' && ref.targetId === selectedId && <button className="btn btn-secondary"
          onClick={() => useUiStore.setState({view:'alerts',destination:undefined,
            alertPosition:{ ...position, trace:{ ...ref, section:'trace', targetId:undefined } } })}>返回告警追溯</button>}
        <ShieldAlert size={16} className="text-brand" />
        <div>
          <h1 className="text-[13px] font-semibold text-ink">故障处理</h1>
          <p className="text-[11px] text-muted">
            健康检查失败后的证据采集、受控重启与验证；命令成功不等于服务恢复。
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <select
            className="field h-7 w-[118px] text-[12px]"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as '' | FaultEventStatus)}
          >
            <option value="">全部状态</option>
            {Object.entries(STATUS_META).map(([status, meta]) => (
              <option key={status} value={status}>
                {meta.label}
              </option>
            ))}
          </select>
          <button type="button" className="btn btn-secondary h-7 text-[12px]" onClick={() => void load()}>
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            刷新
          </button>
          <button type="button" className="btn btn-secondary h-7 text-[12px]" onClick={() => { setPolicyConnectionId(''); setPolicyOpen(true) }}>
            <Settings2 size={12} />
            策略
          </button>
          <button type="button" className="btn btn-primary h-7 text-[12px]" onClick={openCreate}>
            <Plus size={12} />
            新建事件
          </button>
        </div>
      </header>

      {error && (
        <div className="border-b border-danger/30 bg-danger/5 px-4 py-1.5 text-[12px] text-danger">
          {error}
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-[320px_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col border-r border-line bg-panel">
          <div className="border-b border-line px-3 py-2">
            <p className="mb-1.5 text-[11px] font-medium text-muted">
              健康观察策略{policies.length > 0 ? `（${policies.length}）` : ''}
            </p>
            {policies.length === 0 ? (
              <p className="text-[11px] text-muted">暂无策略，点击右上角「策略」新建</p>
            ) : (
              <div className="grid max-h-44 gap-1.5 overflow-y-auto">
                {policies.map((policy) => (
                  <div key={policy.id} className="rounded-lg border border-line bg-canvas px-2 py-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                        {policy.connectionName}
                      </span>
                      <span className="shrink-0 text-[10px] text-muted">
                        {ENV_LABEL[policy.env] ?? policy.env}
                      </span>
                      {policy.autoRecover && (
                        <span className="shrink-0 rounded-full bg-brand-soft px-1.5 text-[10px] text-brand-text">
                          预授权
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-muted">
                      {policy.targets.map((item) => item.containerName).join('、') || '未选择容器'}
                    </p>
                    <div className="mt-1 flex items-center gap-2">
                      <span className="text-[10px] text-muted">
                        今日 {policy.usedToday}/{policy.maxPerDay}
                      </span>
                      <button
                        type="button"
                        className="ml-auto text-[11px] text-brand hover:underline"
                        onClick={() => {
                          setPolicyConnectionId(policy.connectionId)
                          setPolicyOpen(true)
                        }}
                      >
                        管理
                      </button>
                      <button
                        type="button"
                        className="text-[11px] text-danger hover:underline"
                        onClick={() => void handleDeletePolicy(policy)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {loading && events.length === 0 && (
              <p className="px-3 py-4 text-[12px] text-muted">正在加载事件…</p>
            )}
            {!loading && visible.length === 0 && (
              <div className="px-4 py-10 text-center text-[12px] text-muted">
                <ShieldAlert size={22} className="mx-auto mb-2 opacity-50" />
                暂无故障事件
                <p className="mt-1 text-[11px]">可由健康观察自动建立，或点击「新建事件」手动发起。</p>
              </div>
            )}
            {visible.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => void select(item.id === selectedId ? null : item.id)}
                className={`block w-full border-b border-line/60 px-3 py-2.5 text-left transition-colors ${
                  item.id === selectedId ? 'bg-brand-soft/60' : 'hover:bg-panel-soft'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
                    {item.title}
                  </span>
                  <span className={`shrink-0 text-[11px] ${STATUS_META[item.status].className}`}>
                    {STATUS_META[item.status].label}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-muted">
                  {item.targetContainerName} · {item.project || '无项目'} ·{' '}
                  {SOURCE_LABEL[item.source] ?? item.source}
                </p>
                <p className="mt-0.5 text-[11px] text-muted/80">{formatTime(item.updatedAt)}</p>
              </button>
            ))}
          </div>
        </aside>

        <main className="flex min-h-0 flex-col bg-canvas">
          {!selectedId && (
            <div className="grid flex-1 place-items-center px-6 text-center text-[12px] text-muted">
              选择左侧事件查看证据与恢复方案
            </div>
          )}
          {selectedId && detailLoading && !detail && (
            <div className="grid flex-1 place-items-center text-[12px] text-muted">
              <Loader2 size={16} className="animate-spin" />
            </div>
          )}
          {selectedId && detail && <EventDetailPanel key={detail.id} detail={detail} />}
        </main>
      </div>

      {createRequest && (
        <CreateEventDialog request={createRequest} onClose={clearCreateRequest} />
      )}
      {policyOpen && (
        <PolicyDialog
          initialConnectionId={policyConnectionId || undefined}
          onClose={() => setPolicyOpen(false)}
        />
      )}
    </div>
  )
}
