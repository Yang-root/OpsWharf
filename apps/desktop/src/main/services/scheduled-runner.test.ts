import { describe, expect, it, vi } from 'vitest'
import type { InspectionReport } from '../../shared/api'
import {
  failedConnectionIds,
  mergeInspectionReport,
  runInspectionWithRetry
} from './scheduled-runner'

const TEMPLATE_ID = 'mysql-activity'

function makeReport(items: { id: string; ok: boolean; error?: string }[]): InspectionReport {
  return {
    templateId: TEMPLATE_ID,
    templateName: '活动会话',
    type: 'mysql',
    startedAt: '2026-01-01T00:00:00.000Z',
    durationMs: 10,
    successCount: items.filter((item) => item.ok).length,
    failureCount: items.filter((item) => !item.ok).length,
    items: items.map((item) => ({
      connectionId: item.id,
      name: item.id,
      type: 'mysql',
      ok: item.ok,
      durationMs: 5,
      ...(item.error ? { error: item.error } : {})
    }))
  }
}

describe('失败连接重试', () => {
  it('全部成功时不重试', async () => {
    const execute = vi.fn(async () =>
      makeReport([
        { id: 'a', ok: true },
        { id: 'b', ok: true }
      ])
    )

    const result = await runInspectionWithRetry(TEMPLATE_ID, ['a', 'b'], 2, { execute }, 0)

    expect(execute).toHaveBeenCalledTimes(1)
    expect(result.attempts).toBe(1)
    expect(result.status).toBe('success')
  })

  it('仅重试失败连接并合并结果', async () => {
    const execute = vi
      .fn<(templateId: string, connectionIds: string[]) => Promise<InspectionReport>>()
      .mockResolvedValueOnce(
        makeReport([
          { id: 'a', ok: true },
          { id: 'b', ok: false, error: 'timeout' }
        ])
      )
      .mockResolvedValueOnce(makeReport([{ id: 'b', ok: true }]))

    const result = await runInspectionWithRetry(TEMPLATE_ID, ['a', 'b'], 2, { execute }, 0)

    expect(execute).toHaveBeenCalledTimes(2)
    expect(execute.mock.calls[0][1]).toEqual(['a', 'b'])
    expect(execute.mock.calls[1][1]).toEqual(['b'])
    expect(result.attempts).toBe(2)
    expect(result.status).toBe('success')
    expect(result.report.items.map((item) => item.connectionId)).toEqual(['a', 'b'])
    expect(result.report.failureCount).toBe(0)
    expect(result.report.successCount).toBe(2)
  })

  it('重试用尽后保留最终失败结果', async () => {
    const execute = vi.fn(async (_templateId: string, connectionIds: string[]) =>
      makeReport(connectionIds.map((id) => ({ id, ok: false, error: 'refused' })))
    )

    const result = await runInspectionWithRetry(TEMPLATE_ID, ['a', 'b'], 2, { execute }, 0)

    expect(execute).toHaveBeenCalledTimes(3)
    expect(execute.mock.calls[1][1]).toEqual(['a', 'b'])
    expect(execute.mock.calls[2][1]).toEqual(['a', 'b'])
    expect(result.attempts).toBe(3)
    expect(result.status).toBe('failed')
    expect(result.report.failureCount).toBe(2)
  })

  it('部分失败且重试用尽时状态为部分失败', async () => {
    const execute = vi.fn(async (_templateId: string, connectionIds: string[]) =>
      makeReport(
        connectionIds.map((id) => ({
          id,
          ok: id === 'a',
          ...(id === 'a' ? {} : { error: 'refused' })
        }))
      )
    )

    const result = await runInspectionWithRetry(TEMPLATE_ID, ['a', 'b'], 1, { execute }, 0)

    expect(execute).toHaveBeenCalledTimes(2)
    expect(result.attempts).toBe(2)
    expect(result.status).toBe('partial')
  })

  it('批次级错误直接抛出且不重试', async () => {
    const execute = vi.fn(async () => {
      throw new Error('连接不存在：a')
    })

    await expect(
      runInspectionWithRetry(TEMPLATE_ID, ['a'], 3, { execute }, 0)
    ).rejects.toThrow('连接不存在：a')
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('重试前等待配置的间隔', async () => {
    const execute = vi
      .fn<(templateId: string, connectionIds: string[]) => Promise<InspectionReport>>()
      .mockResolvedValueOnce(makeReport([{ id: 'a', ok: false, error: 'timeout' }]))
      .mockResolvedValueOnce(makeReport([{ id: 'a', ok: true }]))
    const sleep = vi.fn(async () => undefined)

    await runInspectionWithRetry(TEMPLATE_ID, ['a'], 1, { execute, sleep }, 1500)

    expect(sleep).toHaveBeenCalledWith(1500)
  })
})

describe('报告合并', () => {
  it('保持原连接顺序并重算成功失败数量', () => {
    const base = makeReport([
      { id: 'a', ok: true },
      { id: 'b', ok: false, error: 'timeout' },
      { id: 'c', ok: false, error: 'timeout' }
    ])
    const retry = makeReport([{ id: 'c', ok: true }])

    const merged = mergeInspectionReport(base, retry, 99)

    expect(merged.items.map((item) => [item.connectionId, item.ok])).toEqual([
      ['a', true],
      ['b', false],
      ['c', true]
    ])
    expect(merged.successCount).toBe(2)
    expect(merged.failureCount).toBe(1)
    expect(merged.durationMs).toBe(99)
    expect(merged.startedAt).toBe(base.startedAt)
  })

  it('列出失败连接 ID', () => {
    expect(
      failedConnectionIds(
        makeReport([
          { id: 'a', ok: true },
          { id: 'b', ok: false }
        ])
      )
    ).toEqual(['b'])
  })
})
