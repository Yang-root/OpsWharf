import {
  AlertCircle,
  Bell,
  CheckCheck,
  CheckCircle2,
  Layers,
  Loader2,
  Send,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { confirmAction } from '../../lib/feedback'
import type { AlertNotification, AlertRule, AlertSeverity } from '@shared/api'
import {
  ALERT_SEVERITY_META,
  describeAlertCondition
} from '@shared/alert-meta'
import { useAlertsStore } from '../../stores/alerts.store'
import { FeishuPanel } from './FeishuPanel'
import { IncidentPanel } from './IncidentPanel'
import { useUiStore } from '../../stores/ui.store'
import { AlertRuleDialog } from './AlertRuleDialog'
import { AlertCorrelationDialog } from './AlertCorrelationDialog'

const SEVERITY_CLASS: Record<AlertSeverity, string> = {
  warning: 'chip-warn',
  critical: 'chip-danger'
}

function formatTime(iso: string): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString()
}

function NotificationRow({
  notification,
  onMarkRead
}: {
  notification: AlertNotification
  onMarkRead: (id: string) => void
}) {
  const unread = !notification.read
  return (
    <div
      className={`rounded-lg border px-3 py-2 ${
        unread ? 'border-brand/35 bg-brand-soft/25' : 'border-line bg-canvas/30'
      }`}
    >
      <div className="flex items-center gap-1.5">
        <span className={`chip shrink-0 ${SEVERITY_CLASS[notification.severity]}`}>
          {ALERT_SEVERITY_META[notification.severity].label}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
          {notification.ruleName || '未命名规则'}
        </span>
        {unread && <span className="chip chip-brand shrink-0">未读</span>}
        <span className="shrink-0 font-mono text-[12px] text-muted">
          {formatTime(notification.createdAt)}
        </span>
      </div>

      <p className="mt-1 text-[12px] leading-4 text-ink/90">{notification.message}</p>

      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
        {notification.taskName && <span className="chip shrink-0">任务：{notification.taskName}</span>}
        {notification.connectionName && (
          <span className="chip shrink-0">连接：{notification.connectionName}</span>
        )}
        {notification.runId && (
          <span className="truncate font-mono text-muted">
            运行 {notification.runId.slice(0, 8)}
          </span>
        )}
        {unread && (
          <button
            type="button"
            onClick={() => onMarkRead(notification.id)}
            className="btn btn-ghost ml-auto h-6 px-1.5 text-[12px]"
          >
            <CheckCircle2 size={10} />
            标为已读
          </button>
        )}
      </div>
    </div>
  )
}

export function AlertsView() {
  const rules = useAlertsStore((s) => s.rules)
  const notifications = useAlertsStore((s) => s.notifications)
  const unreadCount = useAlertsStore((s) => s.unreadCount)
  const loaded = useAlertsStore((s) => s.loaded)
  const busyId = useAlertsStore((s) => s.busyId)
  const error = useAlertsStore((s) => s.error)
  const notice = useAlertsStore((s) => s.notice)
  const load = useAlertsStore((s) => s.load)
  const removeRule = useAlertsStore((s) => s.removeRule)
  const setRuleEnabled = useAlertsStore((s) => s.setRuleEnabled)
  const markRead = useAlertsStore((s) => s.markRead)
  const markAllRead = useAlertsStore((s) => s.markAllRead)
  const clearNotifications = useAlertsStore((s) => s.clearNotifications)
  const clearNotice = useAlertsStore((s) => s.clearNotice)

  const [dialogOpen, setDialogOpen] = useState(false)
  const [feishuOpen, setFeishuOpen] = useState(false)
  const [incidentsOpen, setIncidentsOpen] = useState(() => !!useUiStore.getState().incidentPosition)
  function togglePanel(name: 'incidents' | 'feishu') {
    const showIncidents = name === 'incidents' && !incidentsOpen
    if (destination?.section === 'topology') useUiStore.getState().setView('alerts')
    if (!showIncidents) useUiStore.setState({ incidentPosition: undefined })
    setIncidentsOpen(showIncidents)
    setFeishuOpen(name === 'feishu' && !feishuOpen)
  }
  const destination = useUiStore(s => s.destination)
  useEffect(() => {
    if (destination?.section === 'topology') {
      setIncidentsOpen(true)
      setFeishuOpen(false)
    }
  }, [destination])
  const [analysisOpen, setAnalysisOpen] = useState(false)
  const [editing, setEditing] = useState<AlertRule | null>(null)
  const [filter, setFilter] = useState<'all' | 'unread'>('all')

  useEffect(() => {
    void load()
  }, [load])

  const visible =
    filter === 'unread' ? notifications.filter((item) => !item.read) : notifications
  const enabledCount = rules.filter((rule) => rule.enabled).length

  function openCreate(): void {
    setEditing(null)
    setDialogOpen(true)
  }

  function openEdit(rule: AlertRule): void {
    setEditing(rule)
    setDialogOpen(true)
  }

  async function handleRemoveRule(rule: AlertRule): Promise<void> {
    if (!await confirmAction({ title: '删除告警规则？', message: `将删除「${rule.name}」，已产生的通知会保留。`, confirmLabel: '删除规则', danger: true })) return
    void removeRule(rule.id)
  }

  async function handleClear(): Promise<void> {
    if (!await confirmAction({ title: '清空通知？', message: '将清空全部站内通知，此操作无法撤销。', confirmLabel: '清空通知', danger: true })) return
    void clearNotifications()
  }

  return (
    <div className="mx-auto w-full max-w-[1180px] p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
            <Bell size={18} />
          </span>
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-ink">告警与通知</h1>
            <p className="mt-0.5 text-[12px] text-muted">
              定时巡检结束后按阈值判定并生成站内通知；只读取巡检结果，不执行任何语句。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className="btn btn-secondary h-8 px-3 text-[12px]" aria-expanded={incidentsOpen}
            onClick={() => togglePanel('incidents')}><AlertCircle size={13} />事件中心</button>
          <button type="button" className="btn btn-secondary h-8 px-3 text-[12px]" aria-expanded={feishuOpen}
            onClick={() => togglePanel('feishu')}><Send size={13} />飞书通知</button>
          <button
            type="button"
            onClick={() => setAnalysisOpen(true)}
            className="btn btn-secondary h-8 px-3 text-[12px]"
          >
            <Layers size={13} />
            关联分析
          </button>
          <button
            type="button"
            onClick={() => void markAllRead()}
            disabled={unreadCount === 0}
            className="btn btn-secondary h-8 px-3 text-[12px]"
          >
            <CheckCheck size={13} />
            全部已读
          </button>
          <button
            type="button"
            onClick={handleClear}
            disabled={notifications.length === 0}
            className="btn btn-danger h-8 px-3 text-[12px]"
          >
            <Trash2 size={13} />
            清空通知
          </button>
        </div>
      </header>
      {feishuOpen && <FeishuPanel />}
      {incidentsOpen && <IncidentPanel />}

      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-[12px] text-danger">
          <AlertCircle size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0">{error}</span>
        </div>
      )}
      {notice && (
        <div className="mt-4 flex items-center gap-2 rounded-lg border border-success/25 bg-success/10 px-3 py-2 text-[12px] text-success">
          <CheckCircle2 size={12} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{notice}</span>
          <button
            type="button"
            onClick={clearNotice}
            aria-label="关闭提示"
            className="shrink-0 text-success/70 hover:text-success"
          >
            <X size={11} />
          </button>
        </div>
      )}

      <div className="mt-5 grid gap-4 xl:grid-cols-[350px_minmax(0,1fr)]">
        <section className="rounded-xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <div>
              <h2 className="text-[14px] font-semibold text-ink">阈值规则</h2>
              <p className="mt-0.5 text-[12px] text-muted">
                {rules.length} 条 · {enabledCount} 条启用
              </p>
            </div>
            <button
              type="button"
              onClick={openCreate}
              className="btn btn-primary h-7 px-2.5 text-[12px]"
            >
              <Plus size={11} />
              新建规则
            </button>
          </div>

          <div className="space-y-1.5 p-1.5">
            {!loaded && (
              <p className="flex items-center justify-center gap-1.5 px-2 py-6 text-[12px] text-muted">
                <Loader2 size={11} className="animate-spin" />
                加载规则…
              </p>
            )}

            {loaded && rules.length === 0 && (
              <div className="px-3 py-8 text-center">
                <p className="text-[12px] text-ink">还没有阈值规则</p>
                <p className="mt-1 text-[12px] leading-4 text-muted">
                  新建规则后，定时巡检命中阈值时会生成站内通知。
                </p>
                <button
                  type="button"
                  onClick={openCreate}
                  className="btn btn-secondary mt-3 h-7 px-2.5 text-[12px]"
                >
                  <Plus size={11} />
                  新建规则
                </button>
              </div>
            )}

            {rules.map((rule) => {
              const busy = busyId === rule.id
              return (
                <div
                  key={rule.id}
                  className={`rounded-lg border px-2.5 py-2 transition-colors ${
                    rule.enabled
                      ? 'border-line bg-canvas/40'
                      : 'border-line/60 bg-canvas/20'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`min-w-0 flex-1 truncate text-[12px] ${
                        rule.enabled ? 'font-medium text-ink' : 'text-muted'
                      }`}
                    >
                      {rule.name}
                    </span>
                    <span className={`chip shrink-0 ${SEVERITY_CLASS[rule.severity]}`}>
                      {ALERT_SEVERITY_META[rule.severity].label}
                    </span>
                    {rule.enabled ? (
                      <span className="chip chip-success shrink-0">启用</span>
                    ) : (
                      <span className="chip shrink-0">暂停</span>
                    )}
                  </div>

                  <p className="mt-1 truncate font-mono text-[12px] text-brand">
                    {describeAlertCondition(rule.metric, rule.operator, rule.threshold)}
                  </p>
                  <p className="mt-0.5 truncate text-[12px] text-muted">
                    {rule.templateName} ·{' '}
                    {rule.connectionIds.length > 0
                      ? `${rule.connectionIds.length} 个连接`
                      : '全部连接'}
                    {rule.cooldownMinutes > 0 ? ` · 冷却 ${rule.cooldownMinutes} 分钟` : ''}
                  </p>

                  <div className="mt-1.5 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEdit(rule)}
                      className="btn btn-ghost h-6 px-1.5 text-[12px]"
                    >
                      <Pencil size={10} />
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => void setRuleEnabled(rule.id, !rule.enabled)}
                      disabled={busy}
                      className="btn btn-ghost h-6 px-1.5 text-[12px]"
                    >
                      {busy ? (
                        <Loader2 size={10} className="animate-spin" />
                      ) : rule.enabled ? (
                        <Pause size={10} />
                      ) : (
                        <Play size={10} />
                      )}
                      {rule.enabled ? '暂停' : '启用'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveRule(rule)}
                      className="btn btn-ghost ml-auto h-6 px-1.5 text-[12px] text-danger hover:text-danger"
                    >
                      <Trash2 size={10} />
                      删除
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </section>

        <section className="rounded-xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
            <div className="flex items-center gap-2">
              <Bell size={13} className="text-muted" />
              <h2 className="text-[14px] font-semibold text-ink">站内通知</h2>
              <span className={`chip shrink-0 ${unreadCount > 0 ? 'chip-brand' : ''}`}>
                未读 {unreadCount}
              </span>
            </div>

            <div className="flex items-center gap-1">
              {(['all', 'unread'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setFilter(value)}
                  className={`chip ${
                    filter === value ? 'border-brand/45 bg-brand-soft/50 text-brand' : ''
                  }`}
                >
                  {value === 'all' ? '全部' : '未读'}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2 p-3">
            {!loaded && (
              <p className="flex items-center justify-center gap-1.5 px-2 py-8 text-[12px] text-muted">
                <Loader2 size={11} className="animate-spin" />
                加载通知…
              </p>
            )}

            {loaded && visible.length === 0 && (
              <div className="px-3 py-10 text-center">
                <p className="text-[12px] text-ink">
                  {filter === 'unread' ? '没有未读通知' : '还没有告警通知'}
                </p>
                <p className="mt-1 text-[12px] leading-4 text-muted">
                  {filter === 'unread' ? '所有通知均已处理，可切换到“全部”查看。' : '定时任务运行后，命中阈值规则的通知会出现在这里。'}
                </p>
              </div>
            )}

            {visible.map((notification) => (
              <NotificationRow
                key={notification.id}
                notification={notification}
                onMarkRead={(id) => void markRead([id])}
              />
            ))}
          </div>
        </section>
      </div>

      <AlertRuleDialog open={dialogOpen} editing={editing} onClose={() => setDialogOpen(false)} />
      <AlertCorrelationDialog open={analysisOpen} onClose={() => setAnalysisOpen(false)} />
    </div>
  )
}
