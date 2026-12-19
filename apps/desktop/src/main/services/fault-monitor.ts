import type { StoredFaultPolicy } from './fault.model'
import { isTerminalFaultStatus } from './fault.model'
import {
  autoRecoverFaultEvent,
  createFaultEvent,
  diagnoseFaultEvent,
  listFaultEvents,
  listMonitoredPolicies,
  probePolicyTarget
} from './fault.service'

const DEFAULT_TICK_MS = 15_000

interface FailureStreak {
  failures: number
  lastDetail: string
}

const streaks = new Map<string, FailureStreak>()
const lastChecked = new Map<string, number>()
let timer: NodeJS.Timeout | null = null
let ticking = false

function monitorKey(policyId: string, containerId: string): string {
  return `${policyId}:${containerId}`
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function checkTarget(
  policy: StoredFaultPolicy,
  containerId: string
): Promise<void> {
  const key = monitorKey(policy.id, containerId)
  let probe: { ok: boolean; detail: string }
  try {
    probe = await probePolicyTarget(policy, containerId)
  } catch (error) {
    // 连接失败、权限不足也计入连续失败，事件中会显式记录证据缺口
    probe = { ok: false, detail: message(error) }
  }

  if (probe.ok) {
    streaks.delete(key)
    return
  }

  const failures = (streaks.get(key)?.failures ?? 0) + 1
  streaks.set(key, { failures, lastDetail: probe.detail })
  if (failures < policy.health.failureThreshold) return

  // 同目标未结束事件只更新原事件，不重复建立
  const active = (await listFaultEvents({ connectionId: policy.connectionId, targetContainerId: containerId, limit: 200 })).some(
    (item) => item.targetContainerId === containerId && !isTerminalFaultStatus(item.status)
  )
  if (active) return

  try {
    const event = await createFaultEvent({
      connectionId: policy.connectionId,
      containerId,
      source: 'monitor',
      note: `连续 ${failures} 次健康检查失败：${probe.detail}`
    })
    const diagnosed = await diagnoseFaultEvent({ eventId: event.id })
    if (diagnosed.status === 'waiting-confirm' && policy.autoRecover) {
      await autoRecoverFaultEvent(event.id)
    }
  } catch {
    // 观察任务不能把异常抛回定时器；下一轮继续
  }
}

/** 单轮观察：按策略间隔探测，连续失败达阈值才建立事件。 */
export async function runFaultMonitorTick(now = Date.now()): Promise<void> {
  if (ticking) return
  ticking = true
  try {
    const policies = await listMonitoredPolicies()
    for (const policy of policies) {
      const last = lastChecked.get(policy.id) ?? 0
      if (now - last < policy.health.intervalSec * 1000) continue
      lastChecked.set(policy.id, now)
      for (const target of policy.targets) {
        await checkTarget(policy, target.containerId)
      }
    }
  } finally {
    ticking = false
  }
}

let started = false

/** 应用在线时运行；退出后停止，不宣称无人值守。 */
export function startFaultMonitor(intervalMs = DEFAULT_TICK_MS): void {
  if (started) return
  started = true
  timer = setInterval(() => {
    void runFaultMonitorTick().catch(() => {})
  }, intervalMs)
  timer.unref?.()
  void runFaultMonitorTick().catch(() => {})
}

export function stopFaultMonitor(): void {
  started = false
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

/** 测试辅助：清空内存中的连续失败计数与节流状态。 */
export function resetFaultMonitorForTest(): void {
  streaks.clear()
  lastChecked.clear()
  ticking = false
  stopFaultMonitor()
}
