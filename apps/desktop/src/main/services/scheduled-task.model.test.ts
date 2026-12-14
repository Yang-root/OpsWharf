import { describe, expect, it } from 'vitest'
import type { ScheduledTaskInput } from '../../shared/api'
import {
  deriveRunStatus,
  normalizeCronExpression,
  normalizeTaskInput,
  previewCronExpression,
  toRunConnectionResults,
  trimRunHistory
} from './scheduled-task.model'

const BASE_INPUT: ScheduledTaskInput = {
  name: '每日巡检',
  templateId: 'mysql-activity',
  connectionIds: ['c1', 'c2'],
  cron: '0 2 * * *',
  enabled: true,
  maxRetries: 1,
  concurrency: 1,
  aiAnalysis: false,
  autoFault: false
}

describe('cron 校验', () => {
  it('接受 5 段表达式并返回未来 3 次执行时间', () => {
    const result = previewCronExpression('0 2 * * *')
    expect(result.valid).toBe(true)
    expect(result.normalized).toBe('0 2 * * *')
    expect(result.nextRuns).toHaveLength(3)

    const now = Date.now()
    for (const iso of result.nextRuns) {
      const time = new Date(iso)
      expect(time.getTime()).toBeGreaterThan(now)
      expect(time.getHours()).toBe(2)
      expect(time.getMinutes()).toBe(0)
    }
  })

  it('压缩多余空白', () => {
    expect(normalizeCronExpression('  0   2  *  *   * ')).toBe('0 2 * * *')
    expect(previewCronExpression(' 0   2  *  *   * ').valid).toBe(true)
  })

  it('拒绝段数不为 5 的表达式', () => {
    for (const expression of ['', '0 2 * *', '0 0 2 * * *', '@daily']) {
      const result = previewCronExpression(expression)
      expect(result.valid).toBe(false)
      expect(result.nextRuns).toEqual([])
    }
  })

  it('拒绝非法字段值', () => {
    const result = previewCronExpression('70 * * * *')
    expect(result.valid).toBe(false)
    expect(result.error).toBeTruthy()
  })
})

describe('任务入参归一化', () => {
  it('去重连接、压缩 cron 并保留启用状态', () => {
    const normalized = normalizeTaskInput({
      ...BASE_INPUT,
      name: '  每日巡检  ',
      connectionIds: ['c1', 'c1', 'c2', ''],
      cron: ' 0  2 * * * '
    })
    expect(normalized.name).toBe('每日巡检')
    expect(normalized.connectionIds).toEqual(['c1', 'c2'])
    expect(normalized.cron).toBe('0 2 * * *')
    expect(normalized.enabled).toBe(true)
  })

  it('拒绝空名称、空模板与无连接', () => {
    expect(() => normalizeTaskInput({ ...BASE_INPUT, name: '   ' })).toThrow('任务名称不能为空')
    expect(() => normalizeTaskInput({ ...BASE_INPUT, templateId: ' ' })).toThrow('请选择巡检模板')
    expect(() => normalizeTaskInput({ ...BASE_INPUT, connectionIds: [] })).toThrow(
      '请选择至少一个连接'
    )
  })

  it('拒绝超过 10 个连接', () => {
    const ids = Array.from({ length: 11 }, (_, index) => `c${index}`)
    expect(() => normalizeTaskInput({ ...BASE_INPUT, connectionIds: ids })).toThrow(
      '单个任务最多 10 个连接'
    )
  })

  it('拒绝越界的重试次数与并发上限', () => {
    expect(() => normalizeTaskInput({ ...BASE_INPUT, maxRetries: 4 })).toThrow(
      '失败重试次数需为 0–3 的整数'
    )
    expect(() => normalizeTaskInput({ ...BASE_INPUT, maxRetries: 1.5 })).toThrow()
    expect(() => normalizeTaskInput({ ...BASE_INPUT, concurrency: 0 })).toThrow(
      '并发上限需为 1–3 的整数'
    )
    expect(() => normalizeTaskInput({ ...BASE_INPUT, concurrency: 4 })).toThrow()
  })

  it('拒绝非法 cron', () => {
    expect(() => normalizeTaskInput({ ...BASE_INPUT, cron: '0 2 * *' })).toThrow()
  })

  it('AI 分析与转事件开关按布尔值归一化，缺省为关闭', () => {
    expect(normalizeTaskInput(BASE_INPUT).aiAnalysis).toBe(false)
    expect(normalizeTaskInput(BASE_INPUT).autoFault).toBe(false)
    const enabled = normalizeTaskInput({ ...BASE_INPUT, aiAnalysis: true, autoFault: true })
    expect(enabled.aiAnalysis).toBe(true)
    expect(enabled.autoFault).toBe(true)
    const falsy = normalizeTaskInput({
      ...BASE_INPUT,
      aiAnalysis: 'yes' as unknown as boolean,
      autoFault: 1 as unknown as boolean
    })
    expect(falsy.aiAnalysis).toBe(false)
    expect(falsy.autoFault).toBe(false)
  })
})

describe('运行结果映射', () => {
  const makeReport = (items: { id: string; ok: boolean }[]) => ({
    templateId: 'mysql-activity',
    templateName: '活动会话',
    type: 'mysql' as const,
    startedAt: new Date().toISOString(),
    durationMs: 12,
    successCount: items.filter((item) => item.ok).length,
    failureCount: items.filter((item) => !item.ok).length,
    items: items.map((item) => ({
      connectionId: item.id,
      name: item.id,
      type: 'mysql' as const,
      ok: item.ok,
      durationMs: 4,
      ...(item.ok ? {} : { error: 'timeout' })
    }))
  })

  it('按成功 / 失败数量判定状态', () => {
    expect(deriveRunStatus(makeReport([{ id: 'a', ok: true }]))).toBe('success')
    expect(
      deriveRunStatus(
        makeReport([
          { id: 'a', ok: true },
          { id: 'b', ok: false }
        ])
      )
    ).toBe('partial')
    expect(deriveRunStatus(makeReport([{ id: 'a', ok: false }]))).toBe('failed')
  })

  it('只保留逐连接摘要字段', () => {
    const items = toRunConnectionResults(makeReport([{ id: 'a', ok: false }]))
    expect(items).toEqual([
      { connectionId: 'a', name: 'a', ok: false, durationMs: 4, error: 'timeout' }
    ])
  })

  it('历史裁剪保留最新记录', () => {
    expect(trimRunHistory([1, 2, 3], 2)).toEqual([1, 2])
    expect(trimRunHistory([1, 2, 3], 0)).toEqual([])
  })
})
