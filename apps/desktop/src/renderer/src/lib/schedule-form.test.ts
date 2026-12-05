import { describe, expect, it } from 'vitest'
import { buildSchedule, parseSchedule } from './schedule-form'

describe('常用日程与高级 cron 的边界', () => {
  it('周日 00:00 不变成每天或周一', () => {
    const form = parseSchedule('0 0 * * 0')
    expect(form).toMatchObject({ mode: 'weekly', time: '00:00', weekday: '0' })
    expect(buildSchedule(form)).toBe('0 0 * * 0')
  })
  it('带日期、月份和多个星期的表达式保留高级模式', () => {
    for (const cron of ['0 9 1 * *', '0 9 * 2 *', '0 9 * * 1,3', '0 0 9 * * *']) expect(parseSchedule(cron).mode).toBe('advanced')
  })
  it('不把每小时内 52 分钟刻度误称为每隔 52 分钟', () => {
    expect(parseSchedule('*/52 * * * *').mode).toBe('advanced')
    expect(parseSchedule('*/15 * * * *')).toMatchObject({ mode: 'interval', interval: '15' })
  })
  it('拒绝无效时间，正确保留每天 23:59', () => {
    expect(buildSchedule({ mode: 'daily', time: '24:00', weekday: '1', interval: '15' })).toBeNull()
    expect(buildSchedule({ mode: 'daily', time: '23:59', weekday: '1', interval: '15' })).toBe('59 23 * * *')
  })
})
