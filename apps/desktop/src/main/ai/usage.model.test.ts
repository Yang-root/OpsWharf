import { describe, expect, it } from 'vitest'
import { AiUsageTracker, emptyUsageStats, parsePersistedUsage } from './usage.model'

describe('AiUsageTracker', () => {
  it('初始快照为空', () => {
    const tracker = new AiUsageTracker()
    expect(tracker.snapshot()).toEqual({
      agent: emptyUsageStats(),
      copilot: emptyUsageStats()
    })
  })

  it('采样 used / size 并计算百分比', () => {
    const tracker = new AiUsageTracker()
    tracker.sample('agent', 1200, 64_000, '2026-11-28T10:00:00.000Z')
    const stats = tracker.snapshot().agent
    expect(stats.used).toBe(1200)
    expect(stats.size).toBe(64_000)
    expect(stats.percent).toBe(2)
    expect(stats.samples).toBe(1)
    expect(stats.updatedAt).toBe('2026-11-28T10:00:00.000Z')
  })

  it('非法采样被忽略', () => {
    const tracker = new AiUsageTracker()
    tracker.sample('agent', -1, 100)
    tracker.sample('agent', 10, 0)
    tracker.sample('agent', '10', 100)
    expect(tracker.snapshot().agent.used).toBeNull()
  })

  it('峰值只增不减', () => {
    const tracker = new AiUsageTracker()
    tracker.sample('agent', 500, 1000)
    tracker.sample('agent', 200, 1000)
    expect(tracker.snapshot().agent.peakUsed).toBe(500)
    expect(tracker.snapshot().agent.used).toBe(200)
  })

  it('百分比上限 100', () => {
    const tracker = new AiUsageTracker()
    tracker.sample('copilot', 2000, 1000)
    expect(tracker.snapshot().copilot.percent).toBe(100)
  })

  it('请求与工具调用分别计数，同 toolCallId 只计一次', () => {
    const tracker = new AiUsageTracker()
    tracker.noteRequest('agent')
    tracker.noteRequest('agent')
    tracker.noteToolCall('agent', 't1')
    tracker.noteToolCall('agent', 't1')
    tracker.noteToolCall('agent', 't2')
    expect(tracker.snapshot().agent.requests).toBe(2)
    expect(tracker.snapshot().agent.toolCalls).toBe(2)
  })

  it('模式之间互不影响，reset 清零', () => {
    const tracker = new AiUsageTracker()
    tracker.sample('agent', 10, 100)
    tracker.noteRequest('copilot')
    tracker.reset()
    expect(tracker.snapshot().agent.samples).toBe(0)
    expect(tracker.snapshot().copilot.requests).toBe(0)
  })

  it('解析持久化快照并校验版本与字段', () => {
    const summary = {
      agent: { ...emptyUsageStats(), used: 500, size: 1000, percent: 50, samples: 1 },
      copilot: emptyUsageStats()
    }
    expect(parsePersistedUsage({ version: 1, ...summary })).toEqual(summary)
    expect(parsePersistedUsage({ version: 2, ...summary })).toBeNull()
    expect(parsePersistedUsage({ version: 1, agent: null, copilot: {} })).toBeNull()
    expect(parsePersistedUsage(null)).toBeNull()
  })

  it('hydrate 恢复快照后可继续采样', () => {
    const tracker = new AiUsageTracker()
    tracker.hydrate({
      agent: { ...emptyUsageStats(), used: 300, size: 1000, percent: 30, samples: 2 },
      copilot: emptyUsageStats()
    })
    expect(tracker.snapshot().agent.percent).toBe(30)
    tracker.sample('agent', 400, 1000)
    expect(tracker.snapshot().agent.used).toBe(400)
    expect(tracker.snapshot().agent.percent).toBe(40)
  })
})
