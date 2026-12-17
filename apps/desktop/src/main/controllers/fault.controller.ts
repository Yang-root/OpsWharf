import { onCaseFault } from '../services/incident-case.service'
import { faultSignals } from '../services/feishu.model'
import { publishFeishu } from '../services/feishu.service'
import { BrowserWindow, type IpcMain } from 'electron'
import type {
  FaultCreateInput,
  FaultDiagnoseInput,
  FaultEventQueryInput,
  FaultPolicyInput,
  FaultRecoverInput
} from '../../shared/api'
import { recoverInterruptedFaults } from '../models/fault.repository'
import { startFaultMonitor, stopFaultMonitor } from '../services/fault-monitor'
import {
  createFaultEvent,
  diagnoseFaultEvent,
  executeFaultRecovery,
  getFaultEventDetail,
  listFaultEvents,
  listFaultPolicies,
  onFaultEvent,
  prepareFaultRecovery,
  removeFaultPolicy,
  saveFaultPolicy,
  stopFaultEvent
} from '../services/fault.service'

function assertId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空`)
  return value.trim()
}

export function registerFaultController(ipc: IpcMain): void {
  // 事件状态变化广播到所有窗口，界面按需补拉详情
  onFaultEvent((event) => {
    void onCaseFault(event)
    void publishFeishu(() => faultSignals(event))
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('fault:event', { eventId: event.id, type: 'update', event })
      }
    }
  })

  ipc.handle('fault:listEvents', (_event, input?: FaultEventQueryInput) =>
    listFaultEvents(input)
  )
  ipc.handle('fault:detail', (_event, eventId: unknown) =>
    getFaultEventDetail(assertId(eventId, '事件 ID'))
  )
  ipc.handle('fault:create', (_event, input: FaultCreateInput) => createFaultEvent(input))
  ipc.handle('fault:diagnose', (_event, input: FaultDiagnoseInput) =>
    diagnoseFaultEvent(input)
  )
  ipc.handle('fault:prepareRecover', (_event, input: { eventId: string }) =>
    prepareFaultRecovery({ eventId: assertId(input?.eventId, '事件 ID') })
  )
  ipc.handle('fault:executeRecover', (_event, input: FaultRecoverInput) =>
    executeFaultRecovery({ ...input, eventId: assertId(input?.eventId, '事件 ID') })
  )
  ipc.handle('fault:stop', (_event, input: { eventId: string; reason: string }) =>
    stopFaultEvent({ eventId: assertId(input?.eventId, '事件 ID'), reason: input?.reason ?? '' })
  )
  ipc.handle('fault:listPolicies', () => listFaultPolicies())
  ipc.handle('fault:savePolicy', (_event, input: FaultPolicyInput) => saveFaultPolicy(input))
  ipc.handle('fault:removePolicy', (_event, policyId: unknown) =>
    removeFaultPolicy(assertId(policyId, '策略 ID'))
  )

  // 启动恢复：执行中事件改为 interrupted，再启动在线观察任务
  void recoverInterruptedFaults(events => {
    for (const event of events) void onCaseFault(event)
    void publishFeishu(() => events.flatMap(faultSignals))
  })
    .catch((error) => {
      console.error('故障事件恢复失败', error instanceof Error ? error.message : error)
    })
    .finally(() => {
      startFaultMonitor()
    })
}

export function shutdownFaultController(): void {
  stopFaultMonitor()
}
