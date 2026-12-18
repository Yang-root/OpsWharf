import { describe, expect, it, vi } from 'vitest'
import type { InspectionReportItem } from '../../shared/api'
import type { ChecklistInput, InsightRule, InsightState, Metric } from '../../shared/insights'
import { clusterLogs, MAX_LOG_CHARS } from './insights-logs'
import {
  addDependency, createDraft, diagnose, evaluateRule, publishedChecklist,
  retireDependency, reviewDraft, skipReason, type Target
} from './insights.model'
import { insightsService } from './insights.service'

const tools = vi.hoisted(() => ({ run: vi.fn(), read: vi.fn(), config: vi.fn() }))
vi.mock('../models/connection.repository', () => ({ readConnections: tools.read }))
vi.mock('../models/insights.repository', () => ({
  readInsights: tools.config, updateInsights: (fn: (data: InsightState) => void) => fn(tools.config())
}))
vi.mock('./inspection.service', () => ({ runInspection: tools.run }))
vi.mock('../models/release.repository', () => ({ readReleaseRecords: () => [] }))
vi.mock('./knowledge.service', () => ({ searchKnowledge: () => ({ sourceStates: [], hits: [], conflicts: ['a'] }) }))
vi.mock('../connectors/ssh.connector', () => ({}))
vi.mock('./ssh.service', () => ({}))
const sample = (text: string) => clusterLogs({ source: 'test', unit: 'svc', text, journal: false, minutes: 5 })
const fresh = (): InsightState => ({ checklists: [], links: [], reports: [] })
const targets: Target[] = [
  { id: 'a', name: '主机', type: 'ssh', env: 'test' },
  { id: 'b', name: '主机', type: 'ssh', env: 'test' },
  { id: 'c', name: '主机', type: 'ssh', env: 'prod' }
]
const rule = (metric: Metric): InsightRule =>
  ({ metric, exceptions: [], basis: '标准', operator: 'gte', threshold: 80 })
const draft: ChecklistInput = { name: '清单', env: 'test', rules: [rule('disk'), rule('memory')] }
const review = { approve: true, reviewer: 'A', comment: '测试通过' }
const item: InspectionReportItem = {
  connectionId: 'a', name: '主机', type: 'ssh', ok: true, durationMs: 1,
  metrics: { load1: null, load5: null, load15: null, cpuCount: null, diskUsed: 80,
    diskTotal: 100, memoryUsed: 7, memoryTotal: 10, uptimeSeconds: 0, netRxBytes: 0, netTxBytes: 0 }
}

describe('应用日志', () => {
  it('多行、时区、动态 ID、边界及脱敏', () => {
    const report = sample([
      '2026-01-01T00:00:00Z 旧记录',
      '2026-01-01T00:05:00Z instance=a ERROR request_id=15 password=example',
      '2026-01-01T08:10:00+08:00 instance=b ERROR request_id=24 password=example',
      '   at service (auth.js:1)'
    ].join('\n'))
    expect(report.outside).toBe(1)
    expect(report.patterns).toHaveLength(1)
    expect(report.patterns[0]).toMatchObject({ current: 1, previous: 1, instances: ['a', 'b'], line: 3 })
    expect(report.patterns[0].sample).toContain('auth.js')
    expect(JSON.stringify(report)).not.toContain('example')
  })
  it('空样本、不带时区和截断不会得出成功结论', () => {
    expect(sample('2026-01-01T12:00:00 ERROR').skippedLines).toBe(1)
    expect(sample('').context.candidates).toEqual([])
    expect(sample('x'.repeat(MAX_LOG_CHARS + 1)).truncated).toBe(true)
  })
  it('JSON 行仅分析消息并隐藏凭据', () => {
    const report = sample('{"time":"2026-01-01T08:00:00Z","msg":"ERROR timeout","token":"private"}')
    expect(report.patterns[0].error).toBe(true)
    expect(JSON.stringify(report)).not.toContain('private')
  })
  it('日志入口不接受任意命令或任意时间范围', async () => {
    await expect(insightsService.logs({ source: 'journal', minutes: 1, unit: 'svc' })).rejects.toThrow('窗口')
    await expect(insightsService.logs({ source: 'journal', minutes: 5, unit: 'svc; x' })).rejects.toThrow('单元名')
  })
})

describe('标准清单与关系', () => {
  it('拒绝未知指标、重复规则与环境外例外', () => {
    for (const rules of [[rule('constructor' as Metric)], [rule('disk'), rule('disk')],
      [{ ...rule('disk'), exceptions: ['c'] }]]) {
      expect(() => createDraft(fresh(), { ...draft, rules }, targets)).toThrow()
    }
  })
  it('禁止待审、重复审核及被取代版本执行', () => {
    const data = fresh()
    const first = createDraft(data, draft, targets)
    expect(() => publishedChecklist(data, first.id)).toThrow()
    reviewDraft(data, { id: first.id, ...review })
    expect(() => reviewDraft(data, { id: first.id, ...review })).toThrow()
    const second = createDraft(data, { ...draft, previousId: first.id }, targets)
    expect(publishedChecklist(data, first.id).version).toBe(1)
    reviewDraft(data, { id: second.id, ...review })
    expect(() => publishedChecklist(data, first.id)).toThrow()
    expect(publishedChecklist(data, second.id).version).toBe(2)
  })
  it('区分异常、未知、失败和跳过，正常同源指标作为反证', () => {
    const disk = rule('disk')
    const list = createDraft(fresh(), draft, targets)
    expect(skipReason(list, disk, targets[2])).toContain('环境')
    expect(evaluateRule(disk, item, '例外').status).toBe('skipped')
    expect(evaluateRule(disk, { ...item, metrics: undefined }, '').status).toBe('unknown')
    expect(evaluateRule(disk, { ...item, ok: false, error: 'permission denied' }, '').detail).toBe('权限不足')
    const result = diagnose([evaluateRule(disk, item, ''), evaluateRule(rule('memory'), item, '')])
    expect(result.candidates[0].counter).toContain('内存')
  })
  it('同名目标依据连接和环境隔离，保留修订历史', () => {
    const data = fresh()
    const source = { kind: 'service' as const, connectionId: 'a', name: 'svc' }
    const request = { source, target: { ...source, connectionId: 'b' }, basis: 'v1' }
    expect(() => addDependency(data, { ...request, target: { ...source, connectionId: 'c' } }, targets)).toThrow()
    const link = addDependency(data, request, targets)
    addDependency(data, { ...request, previousId: link.id, basis: 'v2' }, targets)
    expect(link.removedAt).toBeTruthy()
    expect(() => retireDependency(data, link.id)).toThrow()
  })
  it('运行时合并相同模板请求、拒绝越界读取、报告知识冲突并比较上一次结果', async () => {
    const data = fresh()
    const list = createDraft(data, draft, targets)
    reviewDraft(data, { id: list.id, ...review })
    tools.config.mockReturnValue(data)
    tools.read.mockResolvedValue(targets.map(target => ({ ...target, updatedAt: 'v1' })))
    const hostSample = { source: 'ssh-metrics', targetRevision: 'v1', collectedAt: '2026-12-18T01:00:00.000Z' }
    tools.run.mockResolvedValue({ items: [{ ...item, hostSample }] })
    const run = () => insightsService.run({ id: list.id, connectionIds: ['a', 'c'] })
    await run()
    const result = await run()
    expect(tools.run).toHaveBeenCalledTimes(2)
    expect(tools.run).toHaveBeenCalledWith(expect.objectContaining({ connectionIds: ['a'] }), { a: 'v1' })
    expect(result.targets[0].results.every(row => row.detail.includes('连接修订 v1'))).toBe(true)
    expect(result.targets[1].results.every((row) => row.status === 'skipped')).toBe(true)
    expect(result.targets[0].results[0].previous?.value).toBe(80)
    expect(result.targets[0].context.gaps.join('')).toContain('冲突')
  })
})
