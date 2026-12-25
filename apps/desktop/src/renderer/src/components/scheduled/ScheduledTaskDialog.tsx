import { createPortal } from 'react-dom'
import { AlertCircle, CheckCircle2, Clock, Loader2, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { InspectionType, ScheduledCronPreview, ScheduledTask, ScheduledTaskInput } from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import { useInspectionStore } from '../../stores/inspection.store'
import { useScheduledStore } from '../../stores/scheduled.store'
import type { ScheduledPrefill } from '../../stores/ui.store'
import { buildSchedule, parseSchedule, type ScheduleForm } from '../../lib/schedule-form'
import { Select, type SelectOption } from '../ui/Select'
import { Switch } from '../ui/Switch'

const MAX_CONNECTIONS = 10

const TYPE_LABEL: Record<InspectionType, string> = {
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
  redis: 'Redis',
  ssh: 'SSH'
}

const CRON_PRESETS = [
  { label: '每小时', cron: '0 * * * *' },
  { label: '每天 02:00', cron: '0 2 * * *' },
  { label: '每周一 09:00', cron: '0 9 * * 1' },
  { label: '每 15 分钟', cron: '*/15 * * * *' }
]

const WEEKDAYS: SelectOption[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map(
  (label, day) => ({ id: String(day), label: `${label} · 0${day}` })
)

const INTERVAL_OPTIONS: SelectOption[] = [1, 5, 10, 15, 20, 30].map((minutes) => ({
  id: String(minutes),
  label: `${minutes} 分钟`
}))

const EMPTY_FORM: ScheduledTaskInput = {
  name: '',
  templateId: '',
  connectionIds: [],
  cron: '0 2 * * *',
  enabled: true,
  maxRetries: 1,
  concurrency: 1,
  aiAnalysis: false,
  autoFault: false
}

interface ScheduledTaskDialogProps {
  open: boolean
  editing: ScheduledTask | null
  initialPrefill?: ScheduledPrefill | null
  onClose: () => void
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-[12px] font-medium text-ink">{label}</span>
        {hint && <span className="truncate text-[11px] text-muted">{hint}</span>}
      </span>
      {children}
    </div>
  )
}

function OptionRow({
  title,
  description,
  checked,
  disabled,
  onChange
}: {
  title: string
  description: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <div
      className={`flex items-start gap-3 rounded-xl px-3 py-2.5 transition-colors ${
        disabled ? 'opacity-55' : 'hover:bg-panel'
      }`}
    >
      <Switch
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        aria-label={title}
        className="mt-0.5"
      />
      <div className="min-w-0">
        <p className="text-[12px] font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-[12px] leading-4 text-muted">{description}</p>
      </div>
    </div>
  )
}

export function ScheduledTaskDialog({
  open,
  editing,
  initialPrefill,
  onClose
}: ScheduledTaskDialogProps) {
  const templates = useInspectionStore((s) => s.templates)
  const loadTemplates = useInspectionStore((s) => s.loadTemplates)
  const connections = useConnectionStore((s) => s.items)
  const connectionsLoaded = useConnectionStore((s) => s.loaded)
  const loadConnections = useConnectionStore((s) => s.load)
  const save = useScheduledStore((s) => s.save)
  const saving = useScheduledStore((s) => s.saving)

  const [form, setForm] = useState<ScheduledTaskInput>(EMPTY_FORM)
  const [preview, setPreview] = useState<ScheduledCronPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [schedule, setSchedule] = useState<ScheduleForm>(() => parseSchedule(EMPTY_FORM.cron))
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone

  useEffect(() => {
    if (!open) return
    setError(null)
    setPreview(null)
    const cronValue = editing?.cron ?? initialPrefill?.cron ?? EMPTY_FORM.cron
    setSchedule(parseSchedule(cronValue))
    if (editing) {
      setForm({
        id: editing.id,
        name: editing.name,
        templateId: editing.templateId,
        connectionIds: [...editing.connectionIds],
        cron: editing.cron,
        enabled: editing.enabled,
        maxRetries: editing.maxRetries,
        concurrency: editing.concurrency,
        aiAnalysis: editing.aiAnalysis,
        catchUp: editing.catchUp === true,
        autoFault: editing.autoFault
      })
    } else if (initialPrefill) {
      setForm({
        ...EMPTY_FORM,
        name: initialPrefill.name.slice(0, 40),
        templateId: initialPrefill.templateId,
        connectionIds: [...initialPrefill.connectionIds],
        cron: cronValue
      })
    } else {
      setForm({ ...EMPTY_FORM, connectionIds: [] })
    }
    void loadTemplates()
    void loadConnections()
  }, [open, editing, initialPrefill, loadTemplates, loadConnections])

  useEffect(() => {
    if (!open || editing || form.templateId) return
    const first = templates[0]
    if (first) setForm((prev) => ({ ...prev, templateId: prev.templateId || first.id }))
  }, [open, editing, form.templateId, templates])

  useEffect(() => {
    if (!open) return
    setPreview(null)
    let cancelled = false
    const timer = window.setTimeout(() => {
      window.api.scheduled
        .previewCron(form.cron)
        .then((result) => {
          if (!cancelled) setPreview(result)
        })
        .catch((err: unknown) => {
          if (cancelled) return
          setPreview({
            valid: false,
            error: err instanceof Error ? err.message : 'cron 校验失败',
            nextRuns: []
          })
        })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, form.cron])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, saving, onClose])

  if (!open) return null

  const activeTemplate = templates.find((item) => item.id === form.templateId) ?? null
  const canAutoFault = activeTemplate?.supportsFault === true
  const candidates = activeTemplate
    ? connections.filter((item) => item.type === activeTemplate.type)
    : []
  const selectedSet = new Set(form.connectionIds)
  const allSelected = candidates.length > 0 && candidates.every((item) => selectedSet.has(item.id))
  const canSave =
    !saving &&
    (schedule.mode === 'advanced' || buildSchedule(schedule) !== null) &&
    form.name.trim().length > 0 &&
    form.templateId.length > 0 &&
    form.connectionIds.length > 0 &&
    preview?.valid === true

  const templateOptions: SelectOption[] = templates.map((item) => ({
    id: item.id,
    label: `[${TYPE_LABEL[item.type]}] ${item.name}`,
    textValue: `${TYPE_LABEL[item.type]} ${item.name}`
  }))

  function patch(part: Partial<ScheduledTaskInput>): void {
    setForm((prev) => ({ ...prev, ...part }))
    setError(null)
  }

  function changeSchedule(part: Partial<ScheduleForm>): void {
    const next = { ...schedule, ...part }
    setSchedule(next)
    const cron = buildSchedule(next)
    if (cron) patch({ cron })
  }

  function applyCron(cron: string): void {
    setSchedule(parseSchedule(cron))
    patch({ cron })
  }

  function toggleConnection(id: string): void {
    if (form.connectionIds.includes(id)) {
      patch({ connectionIds: form.connectionIds.filter((item) => item !== id) })
      return
    }
    if (form.connectionIds.length >= MAX_CONNECTIONS) {
      setError(`单个任务最多 ${MAX_CONNECTIONS} 个连接`)
      return
    }
    patch({ connectionIds: [...form.connectionIds, id] })
  }

  function toggleAll(): void {
    if (allSelected) {
      patch({ connectionIds: [] })
      return
    }
    patch({ connectionIds: candidates.slice(0, MAX_CONNECTIONS).map((item) => item.id) })
    if (candidates.length > MAX_CONNECTIONS) {
      setError(`单个任务最多 ${MAX_CONNECTIONS} 个连接，已截断选择`)
    }
  }

  async function handleSave(): Promise<void> {
    setError(null)
    const ok = await save({ ...form, name: form.name.trim() })
    if (ok) {
      onClose()
      return
    }
    setError(useScheduledStore.getState().error ?? '保存任务失败')
  }

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={() => !saving && onClose()}>
      <div
        className="dialog-panel w-[720px] max-w-full"
        role="dialog"
        aria-modal="true"
        aria-label={editing ? '编辑定时任务' : '新建定时任务'}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-6 pb-2 pt-5">
          <div>
            <h2 className="text-[16px] font-semibold tracking-[-0.01em] text-ink">
              {editing ? '编辑定时任务' : '新建定时任务'}
            </h2>
            <p className="mt-0.5 text-[12px] text-muted">
              按本地时间 cron 执行内置只读巡检模板；不接受自定义 SQL 或命令。
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭" className="icon-btn -mr-2 -mt-1">
            <X size={16} />
          </button>
        </div>

        <div className="max-h-[calc(100vh-210px)] overflow-y-auto px-6 py-3">
          {/* 基本信息 */}
          <div className="grid grid-cols-2 gap-3">
            <Field label="任务名称" hint="最多 40 个字符">
              <input
                aria-label="任务名称"
                className="field"
                value={form.name}
                maxLength={40}
                placeholder="如 每日 MySQL 巡检"
                onChange={(event) => patch({ name: event.target.value })}
              />
            </Field>

            <Field label="巡检模板">
              <Select
                aria-label="巡检模板"
                value={form.templateId}
                placeholder={templates.length === 0 ? '暂无可选模板' : '选择巡检模板'}
                options={templateOptions}
                onChange={(nextId) => {
                  const next = templates.find((item) => item.id === nextId)
                  patch({
                    templateId: nextId,
                    connectionIds: [],
                    ...(next?.supportsFault ? {} : { autoFault: false })
                  })
                }}
              />
            </Field>
          </div>

          {/* 目标连接 */}
          <div className="mt-4">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="flex items-baseline gap-2">
                <span className="text-[12px] font-medium text-ink">目标连接</span>
                <span className="text-[11px] text-muted">
                  {activeTemplate
                    ? `${TYPE_LABEL[activeTemplate.type]} · 已选 ${form.connectionIds.length} / ${MAX_CONNECTIONS}`
                    : '先选择巡检模板'}
                </span>
              </span>
              <button
                type="button"
                onClick={toggleAll}
                disabled={candidates.length === 0}
                className="btn btn-ghost h-6 px-2 text-[12px]"
              >
                {allSelected ? '清空' : '全选'}
              </button>
            </div>

            <div className="max-h-40 overflow-y-auto rounded-2xl border border-line bg-panel-soft/50 p-1.5">
              {!connectionsLoaded && (
                <p className="flex items-center justify-center gap-1.5 px-2 py-5 text-[12px] text-muted">
                  <Loader2 size={11} className="animate-spin" />
                  加载连接…
                </p>
              )}

              {connectionsLoaded && candidates.length === 0 && (
                <p className="px-2 py-5 text-center text-[12px] text-muted">
                  {activeTemplate
                    ? `没有可用的 ${TYPE_LABEL[activeTemplate.type]} 连接`
                    : '选择模板后显示可用连接'}
                </p>
              )}

              {candidates.map((item) => {
                const checked = selectedSet.has(item.id)
                return (
                  <label
                    key={item.id}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-[12px] transition-colors ${
                      checked ? 'bg-panel shadow-[var(--app-shadow-card)]' : 'hover:bg-panel/70'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={checked}
                      onChange={() => toggleConnection(item.id)}
                    />
                    <span className="min-w-0 flex-1 truncate font-medium text-ink">{item.name}</span>
                    <span className="shrink-0 font-mono text-[11px] text-muted">
                      {item.host}:{item.port}
                    </span>
                    {item.readonly && <span className="chip chip-brand shrink-0">只读</span>}
                  </label>
                )
              })}
            </div>
          </div>

          {/* 调度配置 */}
          <div className="mt-4 rounded-2xl bg-panel-soft/50 p-3">
            <div className="mb-2 flex items-center gap-1.5 px-0.5">
              <Clock size={12} className="text-muted" />
              <span className="text-[12px] font-medium text-ink">调度与重试</span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="执行频率" hint={timezone}>
                <Select
                  aria-label="执行频率"
                  size="sm"
                  triggerClassName="bg-panel"
                  value={schedule.mode}
                  options={[
                    { id: 'daily', label: '每天' },
                    { id: 'weekly', label: '每周' },
                    { id: 'interval', label: '每隔若干分钟' },
                    { id: 'advanced', label: '高级 cron 表达式' }
                  ]}
                  onChange={(value) => changeSchedule({ mode: value as ScheduleForm['mode'] })}
                />
              </Field>

              {schedule.mode === 'daily' || schedule.mode === 'weekly' ? (
                <Field label="执行时间">
                  <input
                    type="time"
                    aria-label="执行时间"
                    className="field h-8 bg-panel"
                    value={schedule.time}
                    onChange={(event) => changeSchedule({ time: event.target.value })}
                  />
                </Field>
              ) : null}

              {schedule.mode === 'weekly' ? (
                <Field label="星期">
                  <Select
                    aria-label="星期"
                    size="sm"
                    triggerClassName="bg-panel"
                    value={schedule.weekday}
                    options={WEEKDAYS}
                    onChange={(weekday) => changeSchedule({ weekday })}
                  />
                </Field>
              ) : null}

              {schedule.mode === 'interval' ? (
                <Field label="间隔">
                  <Select
                    aria-label="间隔"
                    size="sm"
                    triggerClassName="bg-panel"
                    value={schedule.interval}
                    options={INTERVAL_OPTIONS}
                    onChange={(interval) => changeSchedule({ interval })}
                  />
                </Field>
              ) : null}

              {schedule.mode === 'advanced' ? (
                <Field label="cron 表达式" hint="分 时 日 月 周">
                  <input
                    aria-label="cron 表达式"
                    className="field h-8 bg-panel font-mono"
                    value={form.cron}
                    spellCheck={false}
                    onChange={(event) => patch({ cron: event.target.value })}
                  />
                </Field>
              ) : null}

              <Field label="失败重试" hint="仅重试失败连接">
                <Select
                  aria-label="失败重试"
                  size="sm"
                  triggerClassName="bg-panel"
                  value={String(form.maxRetries)}
                  options={[
                    { id: '0', label: '不重试' },
                    { id: '1', label: '1 次' },
                    { id: '2', label: '2 次' },
                    { id: '3', label: '3 次' }
                  ]}
                  onChange={(value) => patch({ maxRetries: Number(value) })}
                />
              </Field>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] text-muted">常用：</span>
              {CRON_PRESETS.map((preset) => (
                <button
                  key={preset.cron}
                  type="button"
                  onClick={() => applyCron(preset.cron)}
                  className="chip h-6 rounded-full bg-panel px-2.5 text-[12px] text-muted shadow-[var(--app-shadow-card)] transition-all duration-150 hover:bg-[var(--app-brand-soft)] hover:text-brand"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div
              className={`mt-2.5 rounded-xl border px-3 py-2.5 transition-colors ${
                preview && !preview.valid
                  ? 'border-transparent bg-danger-bg'
                  : 'border-transparent bg-panel'
              }`}
            >
              {!preview && (
                <p className="agent-shimmer inline-flex items-center gap-1.5 text-[12px] font-medium">
                  校验 cron…
                </p>
              )}
              {preview && !preview.valid && (
                <p className="flex items-start gap-1.5 text-[12px] text-danger">
                  <AlertCircle size={12} className="mt-0.5 shrink-0" />
                  {preview.error ?? 'cron 表达式无效'}
                </p>
              )}
              {preview && preview.valid && (
                <div>
                  <p className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                    <CheckCircle2 size={12} className="text-success" />
                    未来 3 次执行
                    <span className="font-normal text-muted">· {timezone}</span>
                  </p>
                  <ul className="mt-1.5 space-y-1">
                    {preview.nextRuns.map((run) => (
                      <li key={run} className="font-mono text-[12px] text-muted">
                        {new Date(run).toLocaleString()}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>

          {/* 并发与运行策略 */}
          <div className="mt-4 grid grid-cols-2 gap-3">
            <Field label="并发上限" hint="同一任务同时运行的实例数">
              <Select
                aria-label="并发上限"
                value={String(form.concurrency)}
                options={[
                  { id: '1', label: '1（不重叠）' },
                  { id: '2', label: '2' },
                  { id: '3', label: '3' }
                ]}
                onChange={(value) => patch({ concurrency: Number(value) })}
              />
            </Field>

            <div className="flex items-end pb-1">
              <div className="flex h-8 flex-1 items-center justify-between rounded-2lg border border-line bg-panel px-2.5 shadow-[var(--app-shadow-card)]">
                <span className="text-[12px] text-ink">保存后立即启用</span>
                <Switch
                  checked={form.enabled}
                  onChange={(checked) => patch({ enabled: checked })}
                  aria-label="保存后立即启用"
                />
              </div>
            </div>
          </div>

          {editing?.workspaceOnly && (
            <p className="mt-3 rounded-xl bg-panel-soft px-3 py-2 text-[12px] text-muted">
              结果仅保存在定时任务历史，不评估告警或外发。保存将重新绑定所选连接的当前版本。
            </p>
          )}

          <fieldset
            disabled={editing?.workspaceOnly}
            className="mt-4 rounded-2xl bg-panel-soft/50 p-1 disabled:opacity-70"
          >
            <OptionRow
              title="运行后 AI 分析"
              description="汇总异常、可能原因与建议；AI 未启动或调用失败时标记不可用，不阻塞巡检。"
              checked={form.aiAnalysis}
              disabled={editing?.workspaceOnly}
              onChange={(checked) => patch({ aiAnalysis: checked })}
            />
            <OptionRow
              title="恢复后补检一次"
              description="心跳中断至少一分钟后，合并近 24 小时漏跑的计划。只检查当前状态并评估告警，不调用 AI 或自动转故障。"
              checked={!!form.catchUp}
              disabled={editing?.workspaceOnly}
              onChange={(checked) => patch({ catchUp: checked })}
            />
            <OptionRow
              title="异常自动转故障事件"
              description={
                canAutoFault
                  ? '容器异常时自动建立故障事件并采集证据；是否重启仍由故障处理策略决定。'
                  : '仅「容器健康巡检」模板支持。'
              }
              checked={form.autoFault && canAutoFault}
              disabled={!canAutoFault || editing?.workspaceOnly}
              onChange={(checked) => patch({ autoFault: checked })}
            />
          </fieldset>
        </div>

        <div className="flex items-center gap-2 px-6 pb-5 pt-3">
          {error && (
            <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-danger">
              <AlertCircle size={12} className="shrink-0" />
              <span className="min-w-0 truncate">{error}</span>
            </p>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="btn btn-secondary"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!canSave}
              className="btn btn-primary"
            >
              {saving && <Loader2 size={12} className="animate-spin" />}
              {saving ? '保存中…' : '保存任务'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
