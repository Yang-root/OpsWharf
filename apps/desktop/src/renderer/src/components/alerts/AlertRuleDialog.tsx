import { createPortal } from 'react-dom'
import { AlertCircle, Loader2, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { AlertRule, AlertRuleInput, InspectionType } from '@shared/api'
import {
  ALERT_METRIC_META,
  ALERT_OPERATOR_META,
  ALERT_SEVERITY_META,
  alertMetricsForType,
  describeAlertCondition
} from '@shared/alert-meta'
import { useAlertsStore } from '../../stores/alerts.store'
import { useConnectionStore } from '../../stores/connection.store'
import { useInspectionStore } from '../../stores/inspection.store'
import type { AlertRulePrefill } from '../../stores/ui.store'

const MAX_CONNECTIONS = 10

const TYPE_LABEL: Record<InspectionType, string> = {
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
  redis: 'Redis',
  ssh: 'SSH'
}

const COOLDOWN_OPTIONS = [
  { value: 0, label: '不冷却' },
  { value: 5, label: '5 分钟' },
  { value: 15, label: '15 分钟' },
  { value: 30, label: '30 分钟' },
  { value: 60, label: '1 小时' },
  { value: 240, label: '4 小时' },
  { value: 1440, label: '1 天' }
]

const EMPTY_FORM: AlertRuleInput = {
  name: '',
  templateId: '',
  connectionIds: [],
  metric: 'runFailureCount',
  operator: 'gt',
  threshold: 1,
  cooldownMinutes: 15,
  severity: 'warning',
  enabled: true
}

interface AlertRuleDialogProps {
  open: boolean
  editing: AlertRule | null
  initialPrefill?: AlertRulePrefill | null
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

export function AlertRuleDialog({
  open,
  editing,
  initialPrefill,
  onClose
}: AlertRuleDialogProps) {
  const templates = useInspectionStore((s) => s.templates)
  const loadTemplates = useInspectionStore((s) => s.loadTemplates)
  const connections = useConnectionStore((s) => s.items)
  const connectionsLoaded = useConnectionStore((s) => s.loaded)
  const loadConnections = useConnectionStore((s) => s.load)
  const saveRule = useAlertsStore((s) => s.saveRule)
  const saving = useAlertsStore((s) => s.saving)

  const [form, setForm] = useState<AlertRuleInput>(EMPTY_FORM)
  const [thresholdText, setThresholdText] = useState('1')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    if (editing) {
      setForm({
        id: editing.id,
        name: editing.name,
        templateId: editing.templateId,
        connectionIds: [...editing.connectionIds],
        metric: editing.metric,
        operator: editing.operator,
        threshold: editing.threshold,
        cooldownMinutes: editing.cooldownMinutes,
        severity: editing.severity,
        enabled: editing.enabled
      })
      setThresholdText(String(editing.threshold))
    } else if (initialPrefill) {
      setForm({
        ...EMPTY_FORM,
        name: initialPrefill.name.slice(0, 40),
        templateId: initialPrefill.templateId,
        connectionIds: [...initialPrefill.connectionIds],
        metric: initialPrefill.metric,
        operator: initialPrefill.operator,
        threshold: initialPrefill.threshold
      })
      setThresholdText(String(initialPrefill.threshold))
    } else {
      setForm({ ...EMPTY_FORM, connectionIds: [] })
      setThresholdText(String(EMPTY_FORM.threshold))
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
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, saving, onClose])

  if (!open) return null

  const activeTemplate = templates.find((item) => item.id === form.templateId) ?? null
  const metricOptions = activeTemplate ? alertMetricsForType(activeTemplate.type) : []
  const candidates = activeTemplate
    ? connections.filter((item) => item.type === activeTemplate.type)
    : []
  const selectedSet = new Set(form.connectionIds)
  const thresholdValid = thresholdText.trim().length > 0 && Number.isFinite(form.threshold)
  const canSave =
    !saving &&
    form.name.trim().length > 0 &&
    form.templateId.length > 0 &&
    activeTemplate !== null &&
    metricOptions.includes(form.metric) &&
    thresholdValid

  function patch(part: Partial<AlertRuleInput>): void {
    setForm((prev) => ({ ...prev, ...part }))
    setError(null)
  }

  function handleThreshold(text: string): void {
    setThresholdText(text)
    const value = Number(text)
    setForm((prev) => ({ ...prev, threshold: Number.isFinite(value) ? value : Number.NaN }))
    setError(null)
  }

  function handleTemplateChange(templateId: string): void {
    const template = templates.find((item) => item.id === templateId) ?? null
    const metrics = template ? alertMetricsForType(template.type) : []
    const metric = metrics.includes(form.metric) ? form.metric : (metrics[0] ?? form.metric)
    patch({ templateId, connectionIds: [], metric })
  }

  function toggleConnection(id: string): void {
    if (form.connectionIds.includes(id)) {
      patch({ connectionIds: form.connectionIds.filter((item) => item !== id) })
      return
    }
    if (form.connectionIds.length >= MAX_CONNECTIONS) {
      setError(`单条规则最多 ${MAX_CONNECTIONS} 个连接`)
      return
    }
    patch({ connectionIds: [...form.connectionIds, id] })
  }

  async function handleSave(): Promise<void> {
    setError(null)
    const ok = await saveRule({ ...form, name: form.name.trim() })
    if (ok) {
      onClose()
      return
    }
    setError(useAlertsStore.getState().error ?? '保存规则失败')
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
              {editing ? '编辑告警规则' : '新建告警规则'}
            </h2>
            <p className="mt-0.5 text-[12px] text-muted">
              定时巡检结束后按阈值判定，仅在应用内生成通知；不执行任何语句。
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭" className="icon-btn -mr-1 -mt-1">
            <X size={15} />
          </button>
        </div>

        <div className="max-h-[calc(100vh-230px)] overflow-y-auto px-6 py-4">
          {!editing && initialPrefill?.unsupportedHint && (
            <div className="mb-3 flex items-start gap-2 rounded-xl border border-warn/30 bg-warn-bg/60 px-3 py-2 text-[12px] text-warn">
              <AlertCircle size={13} className="mt-0.5 shrink-0" />
              <span>{initialPrefill.unsupportedHint}</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-x-3 gap-y-3">
            <Field label="规则名称" hint="最多 40 个字符">
              <input
                className="field"
                value={form.name}
                maxLength={40}
                placeholder="如 主机内存过高"
                onChange={(event) => patch({ name: event.target.value })}
              />
            </Field>

            <Field label="巡检模板">
              <select
                className="field"
                value={form.templateId}
                onChange={(event) => handleTemplateChange(event.target.value)}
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

          <div className="mt-3 grid grid-cols-3 gap-x-3 gap-y-3">
            <Field label="指标" hint={ALERT_METRIC_META[form.metric]?.scope === 'run' ? '整次运行' : '逐连接'}>
              <select
                className="field"
                value={form.metric}
                onChange={(event) => patch({ metric: event.target.value as AlertRuleInput['metric'] })}
              >
                {metricOptions.length === 0 && <option value="">先选择巡检模板</option>}
                {metricOptions.map((metric) => (
                  <option key={metric} value={metric}>
                    {ALERT_METRIC_META[metric].label}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="比较符">
              <select
                className="field"
                value={form.operator}
                onChange={(event) =>
                  patch({ operator: event.target.value as AlertRuleInput['operator'] })
                }
              >
                {Object.entries(ALERT_OPERATOR_META).map(([value, meta]) => (
                  <option key={value} value={value}>
                    {meta.label}（{meta.symbol}）
                  </option>
                ))}
              </select>
            </Field>

            <Field label="阈值" hint="支持小数">
              <input
                className="field font-mono"
                inputMode="decimal"
                value={thresholdText}
                onChange={(event) => handleThreshold(event.target.value)}
              />
            </Field>
          </div>

          <div className="mt-2 rounded-lg border border-line bg-canvas/40 px-3 py-2">
            <p className="text-[12px] font-medium text-muted">命中条件</p>
            <p className="mt-0.5 font-mono text-[12px] text-ink">
              {activeTemplate && thresholdValid
                ? describeAlertCondition(form.metric, form.operator, form.threshold)
                : '—'}
            </p>
          </div>

          <div className="mt-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="flex items-baseline gap-2">
                <span className="text-[12px] font-medium text-muted">目标连接</span>
                <span className="text-[12px] text-muted">
                  {activeTemplate
                    ? `${TYPE_LABEL[activeTemplate.type]} · 不选表示全部 · 已选 ${form.connectionIds.length} / ${MAX_CONNECTIONS}`
                    : '先选择巡检模板'}
                </span>
              </span>
              <button
                type="button"
                onClick={() => patch({ connectionIds: [] })}
                disabled={form.connectionIds.length === 0}
                className="btn btn-ghost h-6 px-2 text-[12px]"
              >
                清空为全部
              </button>
            </div>

            <div className="max-h-36 overflow-y-auto rounded-lg border border-line bg-canvas/40 p-1">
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
                </label>
              ))}
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3">
            <Field label="严重级别">
              <select
                className="field"
                value={form.severity}
                onChange={(event) =>
                  patch({ severity: event.target.value as AlertRuleInput['severity'] })
                }
              >
                {Object.entries(ALERT_SEVERITY_META).map(([value, meta]) => (
                  <option key={value} value={value}>
                    {meta.label}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="冷却时间" hint="同一目标冷却期内只通知一次">
              <select
                className="field"
                value={form.cooldownMinutes}
                onChange={(event) => patch({ cooldownMinutes: Number(event.target.value) })}
              >
                {COOLDOWN_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <label className="mt-3 flex items-center gap-2 text-[12px] text-muted">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(event) => patch({ enabled: event.target.checked })}
            />
            保存后立即启用
          </label>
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
              {saving ? '保存中…' : '保存规则'}
            </button>
          </div>
        </div>
      </div>
    </div>
  , document.body)
}
