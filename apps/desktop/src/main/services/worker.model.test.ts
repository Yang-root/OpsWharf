import { it, expect } from 'vitest'
import { detectGap, needsCatchUp } from './worker.model'

it('心跳中断只报告当时启用且可能漏跑的任务', () => {
  const last = '2026-01-01T00:00:00Z'
  const now = new Date('2026-01-01T00:03:20Z')
  const template = { name:'每分钟', cron:'* * * * *', enabled:true, updatedAt:last }
  expect(detectGap(last, now, [template, {...template, enabled:false}, {...template, updatedAt:now.toISOString()}])?.pending).toEqual(['每分钟'])
  expect(detectGap(last, new Date(Date.parse(last) + 30000), [template])).toBeUndefined()
  expect(detectGap('broken', now, [])).toBeUndefined()
})

it('只补检有效且明确授权、未被后续执行覆盖的计划', () => {
  const from = '2026-01-01T00:00:00Z'
  const now = new Date('2026-01-01T00:04:20Z')
  const task = { name: '测试', enabled: true, catchUp: true, updatedAt: from, cron: '* * * * *' }
  expect(needsCatchUp(task, from, now)).toBe(true)
  for (const patch of [{ catchUp: undefined }, { enabled: false }, { updatedAt: now.toISOString() },
    { updatedAt: 'bad' }, { cron: 'invalid' }, { cron: '* * * * * *' }]) {
    expect(needsCatchUp({ ...task, ...patch }, from, now)).toBe(false)
  }
  expect(needsCatchUp(task, from, now, '2026-01-01T00:04:01Z')).toBe(false)
  expect(needsCatchUp(task, from, now, '2026-01-01T00:03:01Z')).toBe(true)
  expect(needsCatchUp({ ...task, cron: '0 12 2 1 *' }, from, new Date('2026-01-10'))).toBe(false)
})
