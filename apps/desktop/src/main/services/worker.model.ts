import { Cron } from 'croner'
import type { WorkerStatus } from '../../shared/api'
import type { StoredScheduledTask } from '../models/scheduled-task.repository'

type Task = Pick<StoredScheduledTask, 'enabled' | 'cron' | 'updatedAt' | 'name'>

export function detectGap(last: string, now: Date, tasks: Task[]): WorkerStatus['gap'] {
  const previous = Date.parse(last)
  if (!Number.isFinite(previous) || now.getTime() - previous < 60_000) return
  const pending: string[] = []
  for (const task of tasks) {
    if (!task.enabled) continue
    try {
      const cron = new Cron(task.cron, { paused: true })
      try {
        const first = cron.nextRun(new Date(Math.max(previous, Date.parse(task.updatedAt) || 0)))
        if (first && first < now) pending.push(task.name)
      } finally { cron.stop() }
    } catch { pending.push(task.name + '（计划无效）') }
  }
  return { from: last, until: now.toISOString(), pending }
}

/** 已在最后一个到期点之后采集过时无需重复检查。 */
export function needsCatchUp(task: Task & { catchUp?: boolean }, from: string, until: Date, latest?: string): boolean {
  const start = Date.parse(from)
  const end = until.getTime()
  const updated = Date.parse(task.updatedAt)
  if (!task.enabled || task.catchUp !== true || !Number.isFinite(updated) ||
      !Number.isFinite(start) || !Number.isFinite(end) || end - start < 60_000) return false
  const after = Math.max(start, updated, end - 86_400_000, Date.parse(latest ?? '') || 0)
  if (after >= end || task.cron.trim().split(/\s+/).length !== 5) return false
  try {
    const cron = new Cron(task.cron, { paused: true })
    try {
      const next = cron.nextRun(new Date(after))
      return !!next && next < until
    } finally { cron.stop() }
  } catch { return false }
}
