export type ScheduleMode = 'daily' | 'weekly' | 'interval' | 'advanced'
export interface ScheduleForm { mode: ScheduleMode; time: string; weekday: string; interval: string }
const INTERVALS = new Set(['1', '5', '10', '15', '20', '30'])

/** 仅把可准确表达的 cron 转成常用选项，其他表达式原样留在高级模式。 */
export function parseSchedule(cron: string): ScheduleForm {
  const fallback: ScheduleForm = { mode: 'advanced', time: '02:00', weekday: '1', interval: '15' }
  const fields = cron.trim().split(/\s+/)
  if (fields.length !== 5) return fallback
  const [minute, hour, day, month, weekday] = fields
  if (day !== '*' || month !== '*') return fallback
  if (minute.startsWith('*/') && hour === '*' && weekday === '*' && INTERVALS.has(minute.slice(2))) return { ...fallback, mode: 'interval', interval: minute.slice(2) }
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour) || Number(minute) > 59 || Number(hour) > 23) return fallback
  const time = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
  if (weekday === '*') return { ...fallback, mode: 'daily', time }
  if (/^[0-6]$/.test(weekday)) return { ...fallback, mode: 'weekly', time, weekday }
  return fallback
}

export function buildSchedule(form: ScheduleForm): string | null {
  if (form.mode === 'advanced') return null
  if (form.mode === 'interval') return INTERVALS.has(form.interval) ? `*/${form.interval} * * * *` : null
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time)) return null
  const [hour, minute] = form.time.split(':').map(Number)
  if (form.mode === 'weekly' && !/^[0-6]$/.test(form.weekday)) return null
  return `${minute} ${hour} * * ${form.mode === 'weekly' ? form.weekday : '*'}`
}
