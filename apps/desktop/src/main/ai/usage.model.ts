import type { AiMode, AiUsageStats, AiUsageSummary } from '../../shared/api'

export function emptyUsageStats(): AiUsageStats {
  return {
    used: null,
    size: null,
    percent: null,
    peakUsed: null,
    samples: 0,
    requests: 0,
    toolCalls: 0,
    updatedAt: null
  }
}

/**
 * 会话用量统计。
 * 只消费 ACP usage_update 的 used / size；不估算金额，也不落盘。
 */
export class AiUsageTracker {
  private stats: Record<AiMode, AiUsageStats> = {
    agent: emptyUsageStats(),
    copilot: emptyUsageStats()
  }

  private seenToolCalls = new Set<string>()

  /** 采样一次上下文占用；非法数值直接忽略。 */
  sample(mode: AiMode, used: unknown, size: unknown, at = new Date().toISOString()): void {
    if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return

    const current = this.stats[mode]
    this.stats[mode] = {
      ...current,
      used,
      size,
      percent: Math.min(100, Math.round((used / size) * 100)),
      peakUsed: Math.max(current.peakUsed ?? 0, used),
      samples: current.samples + 1,
      updatedAt: at
    }
  }

  noteRequest(mode: AiMode): void {
    const current = this.stats[mode]
    this.stats[mode] = { ...current, requests: current.requests + 1 }
  }

  /** 同一 toolCallId 只计一次，避免 tool_call 与 tool_call_update 重复。 */
  noteToolCall(mode: AiMode, toolCallId: string): void {
    if (toolCallId) {
      if (this.seenToolCalls.has(`${mode}:${toolCallId}`)) return
      this.seenToolCalls.add(`${mode}:${toolCallId}`)
    }
    const current = this.stats[mode]
    this.stats[mode] = { ...current, toolCalls: current.toolCalls + 1 }
  }

  snapshot(): AiUsageSummary {
    return {
      agent: { ...this.stats.agent },
      copilot: { ...this.stats.copilot }
    }
  }

  reset(): void {
    this.stats = { agent: emptyUsageStats(), copilot: emptyUsageStats() }
    this.seenToolCalls.clear()
  }
}
