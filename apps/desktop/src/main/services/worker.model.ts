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
