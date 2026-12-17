import type { FaultEventStatus, FaultPolicy } from '../../shared/api'

export const FAULT_EVENT_MAX = 200
export interface StoredFaultPolicy extends FaultPolicy {
  counterDate: string
}

const TERMINAL_STATUSES: readonly FaultEventStatus[] = [
  'recovered',
  'failed',
  'stopped',
  'interrupted'
]

const ACTIVE_STATUSES: readonly FaultEventStatus[] = [
  'open',
  'diagnosing',
  'waiting-confirm',
  'recovering',
  'verifying'
]

export function isTerminalFaultStatus(status: FaultEventStatus): boolean {
  return TERMINAL_STATUSES.includes(status)
}

export function isActiveFaultStatus(status: FaultEventStatus): boolean {
  return ACTIVE_STATUSES.includes(status)
}

/** 事件列表排序：进行中优先，其次按更新时间倒序。 */
export function sortFaultEvents<T extends { status: FaultEventStatus; updatedAt: string }>(
  events: T[]
): T[] {
  return [...events].sort((a, b) => {
    const activeDiff = Number(isActiveFaultStatus(b.status)) - Number(isActiveFaultStatus(a.status))
    if (activeDiff !== 0) return activeDiff
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}
