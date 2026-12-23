import type {
  AlertNotification,
  AlertSeverity,
  ScheduledRunRecord,
  ScheduledRunStatus
} from './api'

export type TrendDays = 7 | 14 | 30

export const TREND_DAYS_OPTIONS: TrendDays[] = [7, 14, 30]
export const DEFAULT_TREND_DAYS: TrendDays = 7

export interface TrendSeries {
  key: string
  label: string
  /** 与 labels 等长，按天计数 */
  values: number[]
}

export interface RunTrend {
  labels: string[]
  series: TrendSeries[]
  total: number
  success: number
  failed: number
  skipped: number
  /** 成功数 / 总数，0–100，保留 1 位小数 */
  successRate: number
}

export interface AlertTrend {
  labels: string[]
  series: TrendSeries[]
  total: number
  warning: number
  critical: number
}

interface TrendSlot {
  key: string
  label: string
}

const RUN_SERIES: { key: ScheduledRunStatus; label: string }[] = [
  { key: 'success', label: '成功' },
  { key: 'partial', label: '部分失败' },
  { key: 'failed', label: '失败' },
  { key: 'skipped', label: '跳过' }
]

const ALERT_SERIES: { key: AlertSeverity; label: string }[] = [
  { key: 'warning', label: '警告' },
  { key: 'critical', label: '严重' }
]

function dateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** 本地自然日槽位：今天及之前 N-1 天，最旧在前。 */
function buildSlots(days: TrendDays, now: Date): TrendSlot[] {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const slots: TrendSlot[] = []
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offset)
    slots.push({
      key: dateKey(date),
      label: `${date.getMonth() + 1}/${date.getDate()}`
    })
  }
  return slots
}

export function buildTrendLabels(days: TrendDays, now: Date = new Date()): string[] {
  return buildSlots(days, now).map((slot) => slot.label)
}

export function buildRunTrend(
  runs: ScheduledRunRecord[],
  days: TrendDays,
  now: Date = new Date()
): RunTrend {
  const slots = buildSlots(days, now)
  const index = new Map(slots.map((slot, position) => [slot.key, position]))
  const counts: Record<ScheduledRunStatus, number[]> = {
    success: Array(slots.length).fill(0),
    partial: Array(slots.length).fill(0),
    failed: Array(slots.length).fill(0),
    skipped: Array(slots.length).fill(0)
  }

  let total = 0
  let success = 0
  let failed = 0
  let skipped = 0

  for (const run of runs) {
    const started = new Date(run.startedAt)
    if (Number.isNaN(started.getTime())) continue
    const position = index.get(dateKey(started))
    if (position === undefined) continue

    counts[run.status][position] += 1
    total += 1
    if (run.status === 'success') success += 1
    else if (run.status === 'skipped') skipped += 1
    else failed += 1
  }

  return {
    labels: slots.map((slot) => slot.label),
    series: RUN_SERIES.map((item) => ({
      key: item.key,
      label: item.label,
      values: counts[item.key]
    })),
    total,
    success,
    failed,
    skipped,
    successRate: total > 0 ? Math.round((success / total) * 1000) / 10 : 0
  }
}

export function buildAlertTrend(
  notifications: AlertNotification[],
  days: TrendDays,
  now: Date = new Date()
): AlertTrend {
  const slots = buildSlots(days, now)
  const index = new Map(slots.map((slot, position) => [slot.key, position]))
  const counts: Record<AlertSeverity, number[]> = {
    warning: Array(slots.length).fill(0),
    critical: Array(slots.length).fill(0)
  }

  let total = 0
  let warning = 0
  let critical = 0

  for (const notification of notifications) {
    const created = new Date(notification.createdAt)
    if (Number.isNaN(created.getTime())) continue
    const position = index.get(dateKey(created))
    if (position === undefined) continue

    counts[notification.severity][position] += 1
    total += 1
    if (notification.severity === 'critical') critical += 1
    else warning += 1
  }

  return {
    labels: slots.map((slot) => slot.label),
    series: ALERT_SERIES.map((item) => ({
      key: item.key,
      label: item.label,
      values: counts[item.key]
    })),
    total,
    warning,
    critical
  }
}

/** 读取持久化范围；仅接受 7 / 14 / 30。 */
export function parseTrendDays(value: unknown): TrendDays {
  const parsed = typeof value === 'number' ? value : Number(value)
  return parsed === 14 || parsed === 30 ? parsed : DEFAULT_TREND_DAYS
}

/** 跨连接的批次无法按部分目标解释其总状态，整批排除。 */
export function scopedRuns(items:ScheduledRunRecord[], ids:string[]) {
  return items.filter(r => r.items.length > 0 && r.items.every(i => ids.includes(i.connectionId)))
}
export function scopedAlerts(items:AlertNotification[], ids:string[]) {
  return items.filter(a => a.connectionId && ids.includes(a.connectionId))
}
