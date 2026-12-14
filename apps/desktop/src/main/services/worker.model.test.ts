import { it, expect } from 'vitest'
import { detectGap } from './worker.model'

it('心跳中断只报告当时启用且可能漏跑的任务', () => {
  const last = '2026-01-01T00:00:00Z'
  const now = new Date('2026-01-01T00:03:20Z')
  const template = { name:'每分钟', cron:'* * * * *', enabled:true, updatedAt:last }
  expect(detectGap(last, now, [template, {...template, enabled:false}, {...template, updatedAt:now.toISOString()}])?.pending).toEqual(['每分钟'])
  expect(detectGap(last, new Date(Date.parse(last) + 30000), [template])).toBeUndefined()
  expect(detectGap('broken', now, [])).toBeUndefined()
})
