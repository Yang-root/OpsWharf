import { describe, expect, it } from 'vitest'
import type { DiagnosisReport, InspectionReport } from '../../../shared/api'
import { windowTask } from './window-tasks'

describe('窗口内任务记录', () => {
  it('同一时刻同名报告重排仍可定位，被淘汰后不按位置替代', () => {
    const first = { templateName: '巡检', startedAt: '2026-01-01', items: [{ name: 'A', ok: true }] } as InspectionReport
    const second = { ...first }
    const id = windowTask(first).id
    const reports = [second, first]
    expect(reports.findIndex(r => windowTask(r).id === id)).toBe(1)
    reports.pop()
    expect(reports.findIndex(r => windowTask(r).id === id)).toBe(-1)
  })
  it('诊断发现异常与诊断步骤失败有区别', () => {
    const report = { id: 'd', targets: [{ name: '服务' }], steps: [{ status: 'warn' }] } as DiagnosisReport
    expect(windowTask(report)).toMatchObject({ id: 'd', state: '已完成，需关注', category: 'finished' })
    expect(windowTask({ ...report, steps: [{ ...report.steps[0], status: 'error' }] })).toMatchObject({ category: 'failed' })
  })
})
