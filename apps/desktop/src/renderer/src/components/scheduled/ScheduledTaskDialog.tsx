import { createPortal } from 'react-dom'
import { AlertCircle, Loader2, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { InspectionType, ScheduledCronPreview, ScheduledTask, ScheduledTaskInput } from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import { useInspectionStore } from '../../stores/inspection.store'
import { useScheduledStore } from '../../stores/scheduled.store'
import { buildSchedule, parseSchedule, type ScheduleForm } from '../../lib/schedule-form'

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
  onClose: () => void
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-[12px] font-medium text-muted">{label}</span>
        {hint && <span className="text-[12px] text-muted">{hint}</span>}
      </span>
      {children}
    </label>
  )
}

export function ScheduledTaskDialog({ open, editing, onClose }: ScheduledTaskDialogProps) {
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
    setSchedule(parseSchedule(editing?.cron ?? EMPTY_FORM.cron))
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
    } else {
      setForm({ ...EMPTY_FORM, connectionIds: [] })
    }
    void loadTemplates()
    void loadConnections()
  }, [open, editing, loadTemplates, loadConnections])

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
        className="dialog-panel w-[680px] max-w-full"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-6 py-4">
          <div>
            <h2 className="text-[14px] font-semibold tracking-tight text-ink">
              {editing ? '编辑定时任务' : '新建定时任务'}
            </h2>
            <p className="mt-0.5 text-[12px] text-muted">
              按本地时间 cron 执行内置只读巡检模板；不接受自定义 SQL 或命令。
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭" className="icon-btn -mr-1 -mt-1">
            <X size={15} />
          </button>
        </div>

        <div className="max-h-[calc(100vh-230px)] overflow-y-auto px-6 py-4">
          <div className="grid grid-cols-2 gap-x-3 gap-y-3">
            <Field label="任务名称" hint="最多 40 个字符">
              <input
                className="field"
                value={form.name}
                maxLength={40}
                placeholder="如 每日 MySQL 巡检"
                onChange={(event) => patch({ name: event.target.value })}
              />
            </Field>

            <Field label="巡检模板">
              <select
                className="field"
                value={form.templateId}
                onChange={(event) => {
                  const nextId = event.target.value
                  const next = templates.find((item) => item.id === nextId)
                  patch({
                    templateId: nextId,
                    connectionIds: [],
                    ...(next?.supportsFault ? {} : { autoFault: false })
                  })
                }}
              >
                {templates.length === 0 && <option value="">暂无可选模板</option>}
                {templates.map((item) => (
                  <option key={item.id} value={item.id}>
                    [{TYPE_LABEL[item.type]}] {item.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div className="mt-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="flex items-baseline gap-2">
                <span className="text-[12px] font-medium text-muted">目标连接</span>
                <span className="text-[12px] text-muted">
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

            <div className="max-h-40 overflow-y-auto rounded-lg border border-line bg-canvas/40 p-1">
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

              {candidates.map((item) => (
                <label
                  key={item.id}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[12px] text-muted transition-colors hover:bg-panel-soft"
                >
                  <input
                    type="checkbox"
                    checked={selectedSet.has(item.id)}
                    onChange={() => toggleConnection(item.id)}
                  />
                  <span className="min-w-0 flex-1 truncate text-ink">{item.name}</span>
                  <span className="shrink-0 font-mono text-[12px] text-muted">
                    {item.host}:{item.port}
                  </span>
                  {item.readonly && <span className="chip chip-brand shrink-0">只读</span>}
                </label>
              ))}
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3">
            <Field label="执行频率" hint={timezone}>
              <select aria-label="执行频率" className="field" value={schedule.mode} onChange={(event) => changeSchedule({ mode: event.target.value as ScheduleForm['mode'] })}>
                <option value="daily">每天</option><option value="weekly">每周</option><option value="interval">每隔若干分钟</option><option value="advanced">高级 cron 表达式</option>
              </select>
            </Field>
            {schedule.mode === 'daily' || schedule.mode === 'weekly' ? <Field label="执行时间"><input type="time" className="field" value={schedule.time} onChange={(event) => changeSchedule({ time: event.target.value })} /></Field> : null}
            {schedule.mode === 'weekly' && <Field label="星期"><select aria-label="星期" className="field" value={schedule.weekday} onChange={(event) => changeSchedule({ weekday: event.target.value })}>{['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map((label, day) => <option key={day} value={day}>{label}</option>)}</select></Field>}
            {schedule.mode === 'interval' && <Field label="间隔"><select aria-label="间隔" className="field" value={schedule.interval} onChange={(event) => changeSchedule({ interval: event.target.value })}>{[1, 5, 10, 15, 20, 30].map((minutes) => <option key={minutes} value={minutes}>{minutes} 分钟</option>)}</select></Field>}
            {schedule.mode === 'advanced' && <Field label="cron 表达式" hint="分 时 日 月 周">
              <input
                className="field font-mono"
                value={form.cron}
                spellCheck={false}
                onChange={(event) => patch({ cron: event.target.value })}
              />
            </Field>}

            <Field label="失败重试" hint="仅重试失败连接">
              <select
                className="field"
                value={form.maxRetries}
                onChange={(event) => patch({ maxRetries: Number(event.target.value) })}
              >
                <option value={0}>不重试</option>
                <option value={1}>1 次</option>
                <option value={2}>2 次</option>
                <option value={3}>3 次</option>
              </select>
            </Field>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1">
            {CRON_PRESETS.map((preset) => (
              <button
                key={preset.cron}
                type="button"
                onClick={() => applyCron(preset.cron)}
                className="chip hover:border-line-strong hover:text-ink"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="mt-2 rounded-lg border border-line bg-canvas/40 px-3 py-2">
            {!preview && <p className="text-[12px] text-muted">校验 cron…</p>}
            {preview && !preview.valid && (
              <p className="flex items-start gap-1.5 text-[12px] text-danger">
                <AlertCircle size={11} className="mt-0.5 shrink-0" />
                {preview.error ?? 'cron 表达式无效'}
              </p>
            )}
            {preview && preview.valid && (
              <div>
                <p className="text-[12px] font-medium text-muted">未来 3 次执行 · {timezone}</p>
                <ul className="mt-1 space-y-0.5">
                  {preview.nextRuns.map((run) => (
                    <li key={run} className="font-mono text-[12px] text-ink/80">
                      {new Date(run).toLocaleString()}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3">
            <Field label="并发上限" hint="同一任务同时运行的实例数">
              <select
                className="field"
                value={form.concurrency}
                onChange={(event) => patch({ concurrency: Number(event.target.value) })}
              >
                <option value={1}>1（不重叠）</option>
                <option value={2}>2</option>
                <option value={3}>3</option>
              </select>
            </Field>

            <label className="flex items-end gap-2 pb-1.5 text-[12px] text-muted">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(event) => patch({ enabled: event.target.checked })}
              />
              保存后立即启用
            </label>
          </div>

          {editing?.workspaceOnly && <p className="mt-3 text-[12px] text-muted">
            结果仅保存在定时任务历史，不评估告警或外发。保存将重新绑定所选连接的当前版本。
          </p>}
          <fieldset disabled={editing?.workspaceOnly} className="mt-3 space-y-2 rounded-lg border border-line bg-canvas/40 px-3 py-2">
            <label className="flex items-start gap-2 text-[12px] text-muted">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={form.aiAnalysis}
                onChange={(event) => patch({ aiAnalysis: event.target.checked })}
              />
              <span className="min-w-0">
                <span className="text-ink">运行后 AI 分析</span>
                <span className="mt-0.5 block leading-4">
                  汇总异常、可能原因与建议；AI 未启动或调用失败时标记不可用，不阻塞巡检。
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2 text-[12px] text-muted">
              <input type="checkbox" className="mt-0.5" checked={!!form.catchUp}
                onChange={event => patch({ catchUp: event.target.checked })} />
              <span>
                <span className="text-ink">恢复后补检一次</span>
                <span className="mt-0.5 block leading-4">
                  心跳中断至少一分钟后，合并近 24 小时漏跑的计划。只检查当前状态并评估告警，不调用 AI 或自动转故障。
                </span>
              </span>
            </label>
            <label
              className={`flex items-start gap-2 text-[12px] ${
                canAutoFault ? 'text-muted' : 'text-muted/60'
              }`}
            >
              <input
                type="checkbox"
                className="mt-0.5"
                checked={form.autoFault && canAutoFault}
                disabled={!canAutoFault}
                onChange={(event) => patch({ autoFault: event.target.checked })}
              />
              <span className="min-w-0">
                <span className={canAutoFault ? 'text-ink' : 'text-muted'}>异常自动转故障事件</span>
                <span className="mt-0.5 block leading-4">
                  {canAutoFault
                    ? '容器异常时自动建立故障事件并采集证据；是否重启仍由故障处理策略决定。'
                    : '仅「容器健康巡检」模板支持。'}
                </span>
              </span>
            </label>
          </fieldset>
        </div>

        <div className="flex items-center gap-2 border-t border-line px-6 py-3">
          {error && (
            <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-danger">
              <AlertCircle size={11} className="shrink-0" />
              <span className="min-w-0 truncate">{error}</span>
            </p>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="btn btn-secondary h-8 px-3 text-[12px]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!canSave}
              className="btn btn-primary h-8 px-3 text-[12px]"
            >
              {saving && <Loader2 size={12} className="animate-spin" />}
              {saving ? '保存中…' : '保存任务'}
            </button>
          </div>
        </div>
      </div>
    </div>
  , document.body)
}
