import type {
  FaultEventSource,
  FaultEventSummary,
  InspectionAnomaly,
  InspectionReport,
  ScheduledFaultOutcome
} from '../../shared/api'
import {
  autoRecoverFaultEvent,
  createFaultEvent,
  diagnoseFaultEvent,
  listFaultEvents
} from './fault.service'
import { isTerminalFaultStatus } from './fault.model'
import { detectInspectionAnomalies } from './inspection-analysis'

/** 同目标终态事件在冷却期内不再重复建立。 */
export const INSPECTION_FAULT_COOLDOWN_MS = 30 * 60_000
/** 单次运行最多建立的事件数，避免异常风暴拖垮事件文件。 */
export const MAX_INSPECTION_FAULTS_PER_RUN = 5

export interface InspectionFaultDeps {
  listEvents: (input: { connectionId: string; targetContainerId: string; limit: number }) => Promise<FaultEventSummary[]>
  createEvent: (input: {
    connectionId: string
    containerId: string
    source: FaultEventSource
    note?: string
  }) => Promise<{ id: string }>
  diagnoseEvent: (input: { eventId: string }) => Promise<{ status: string }>
  autoRecover: (eventId: string) => Promise<{ started: boolean; message: string }>
  now?: () => number
}

const defaultDeps: InspectionFaultDeps = {
  listEvents: (input) => listFaultEvents(input),
  createEvent: (input) => createFaultEvent(input),
  diagnoseEvent: (input) => diagnoseFaultEvent(input),
  autoRecover: (eventId) => autoRecoverFaultEvent(eventId)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isWithinCooldown(event: FaultEventSummary, cutoff: number): boolean {
  if (!isTerminalFaultStatus(event.status)) return false
  const updated = Date.parse(event.updatedAt)
  return Number.isFinite(updated) && updated >= cutoff
}

/**
 * 巡检异常转故障事件：只处理容器健康异常。
 * 去重（未结束事件）→ 冷却（30 分钟）→ 单轮上限，再复用 046 的创建 / 诊断 / 自动恢复。
 * 任何单容器失败只记录错误，不中断其余容器。
 */
export async function handleInspectionFaults(
  input: {
    report: InspectionReport
    taskName: string
    anomalies?: InspectionAnomaly[]
  },
  deps: InspectionFaultDeps = defaultDeps
): Promise<ScheduledFaultOutcome> {
  const anomalies = (input.anomalies ?? detectInspectionAnomalies(input.report)).filter(
    (item) => item.kind === 'container-health' && Boolean(item.containerId)
  )

  const now = deps.now ? deps.now() : Date.now()
  const cutoff = now - INSPECTION_FAULT_COOLDOWN_MS
  const handled = new Set<string>()
  const errors: string[] = []
  const eventIds: string[] = []
  let created = 0
  let skipped = 0

  for (const anomaly of anomalies) {
    const containerId = anomaly.containerId ?? ''
    const key = `${anomaly.connectionId}:${containerId}`
    if (handled.has(key)) {
      skipped += 1
      continue
    }
    handled.add(key)

    if (created >= MAX_INSPECTION_FAULTS_PER_RUN) {
      skipped += 1
      continue
    }

    try {
      const events = await deps.listEvents({ connectionId: anomaly.connectionId, targetContainerId: containerId, limit: 200 })
      const sameTarget = events.filter((item) => item.targetContainerId === containerId)
      if (sameTarget.some((item) => !isTerminalFaultStatus(item.status))) {
        skipped += 1
        continue
      }
      if (sameTarget.some((item) => isWithinCooldown(item, cutoff))) {
        skipped += 1
        continue
      }

      const event = await deps.createEvent({
        connectionId: anomaly.connectionId,
        containerId,
        source: 'inspection',
        note: `巡检任务「${input.taskName}」发现容器异常：${anomaly.title}`
      })
      eventIds.push(event.id)
      created += 1

      const diagnosed = await deps.diagnoseEvent({ eventId: event.id })
      if (diagnosed.status === 'waiting-confirm') {
        // 是否真的自动恢复由 046 策略决定，这里只触发入口
        await deps.autoRecover(event.id)
      }
    } catch (error) {
      errors.push(`${anomaly.containerName ?? containerId}：${errorMessage(error)}`)
    }
  }

  return {
    created,
    skipped,
    eventIds,
    ...(errors.length > 0 ? { error: errors.slice(0, 3).join('；').slice(0, 500) } : {})
  }
}
