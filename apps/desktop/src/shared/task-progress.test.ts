import { it, expect } from 'vitest'
import type { RunbookRunSummary } from './api'
import { countProgress, recordProgress, reportOutcome } from './task-progress'

it('跳过、待执行、等待部署和中断不冒充成功', () => {
  const result = countProgress([{ status: 'failed' }, { status: 'pending' }, { status: 'waiting' },
    { status: 'skipped' }, { status: 'interrupted' }, { status: 'running' }, { status: 'cancelled' }])
  expect(result).toMatchObject({ total: 7, processed: 2, failed: 1, skipped: 1 })
  expect(reportOutcome(result)).toBe('执行失败')
  expect(reportOutcome(countProgress([{ status: 'skipped' }]))).toBe('未执行')
  expect(countProgress([{ status: 'running' }], null).total).toBeNull()
})

it('区分发现异常、部分失败与全部失败', () => {
  expect(reportOutcome(countProgress([{ status: 'warn' }]))).toBe('已完成，需关注')
  expect(reportOutcome(countProgress([{ ok: true }, { ok: false }]))).toBe('部分完成')
  expect(reportOutcome(countProgress([{ status: 'error' }]))).toBe('执行失败')
  expect(reportOutcome(countProgress([{ ok: true }]))).toBe('已完成')
})

it('旧手册无计划分母，写入结果不明或已人工核对均不推断成失败', () => {
  const run = { runbookId: 'book', steps: [{ status: 'failed', uncertain: true }] } as RunbookRunSummary
  expect(recordProgress(run)).toMatchObject({ total: null, uncertain: 1, failed: 0 })
  expect(recordProgress({ ...run, plannedSteps: 3, review: { outcome: 'confirmed', at: 'now' } }))
    .toMatchObject({ total: 3, processed: 1, uncertain: 0, reviewed: 1, failed: 0 })
  expect(recordProgress({ ...run, plannedSteps: 0 }).total).toBeNull()
})
