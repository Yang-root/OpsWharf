import type { IpcMain } from 'electron'
import { registerProjectPipeline } from './project-release.controller'
import type {
  ReleaseApplicationInput,
  ReleaseBatchExecuteInput,
  ReleaseBatchInput,
  ReleaseExecuteInput,
  ReleaseFreezeWindowInput,
  ReleasePreviewInput,
  ReleasePromotionInput,
  ReleaseTicketDecisionInput,
  ReleaseTicketInput,
  ReleaseWebhookConfigInput
} from '../../shared/api'
import {
  approveReleaseTicket,
  cancelReleaseTicket,
  createReleaseTicket,
  executeRelease,
  executeReleaseBatch,
  executeRollback,
  getRelease,
  getReleaseBatch,
  initializeReleaseService,
  listReleaseApplications,
  listReleaseBatches,
  listReleaseFreezeWindows,
  listReleaseTickets,
  listReleases,
  prepareRelease,
  prepareReleaseBatch,
  preparePromotion,
  prepareRollback,
  listPromotionTargets,
  rejectReleaseTicket,
  removeReleaseApplication,
  removeReleaseFreezeWindow,
  saveReleaseApplication,
  saveReleaseFreezeWindow
} from '../services/release.service'
import {
  getReleaseWebhookConfig,
  initializeReleaseWebhook,
  listReleaseWebhookLogs,
  rotateReleaseWebhookToken,
  saveReleaseWebhookConfig
} from '../services/release.webhook'

function requireId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空`)
  return value.trim()
}

export function registerReleaseController(ipc: IpcMain): void {
  registerProjectPipeline(ipc)
  ipc.handle('releases:applications', () => listReleaseApplications())
  ipc.handle('releases:saveApplication', (_event, input: ReleaseApplicationInput) =>
    saveReleaseApplication(input)
  )
  ipc.handle('releases:removeApplication', (_event, id: unknown) =>
    removeReleaseApplication(requireId(id, '应用 ID'))
  )
  ipc.handle('releases:prepare', (_event, input: ReleasePreviewInput) => prepareRelease(input))
  ipc.handle('releases:execute', (_event, input: ReleaseExecuteInput) => executeRelease(input))
  ipc.handle('releases:prepareRollback', (_event, applicationId: unknown) =>
    prepareRollback(requireId(applicationId, '应用 ID'))
  )
  ipc.handle('releases:executeRollback', (_event, input: ReleaseExecuteInput) =>
    executeRollback(input)
  )
  ipc.handle('releases:list', (_event, applicationId?: string, limit?: number) =>
    listReleases(applicationId, limit)
  )
  ipc.handle('releases:detail', (_event, releaseId: unknown) =>
    getRelease(requireId(releaseId, '发布 ID'))
  )
  ipc.handle('releases:promotionTargets', (_event, applicationId: unknown) =>
    listPromotionTargets(requireId(applicationId, '应用 ID'))
  )
  ipc.handle('releases:preparePromotion', (_event, input: ReleasePromotionInput) =>
    preparePromotion(input)
  )
  ipc.handle('releases:prepareBatch', (_event, input: ReleaseBatchInput) =>
    prepareReleaseBatch(input)
  )
  ipc.handle('releases:executeBatch', (_event, input: ReleaseBatchExecuteInput) =>
    executeReleaseBatch(input)
  )
  ipc.handle('releases:batchList', (_event, limit?: number) => listReleaseBatches(limit))
  ipc.handle('releases:batchDetail', (_event, planId: unknown) =>
    getReleaseBatch(requireId(planId, '计划 ID'))
  )

  ipc.handle('releases:tickets', (_event, applicationId?: string) =>
    listReleaseTickets(applicationId)
  )
  ipc.handle('releases:createTicket', (_event, input: ReleaseTicketInput) =>
    createReleaseTicket(input)
  )
  ipc.handle('releases:approveTicket', (_event, input: ReleaseTicketDecisionInput) =>
    approveReleaseTicket(input)
  )
  ipc.handle('releases:rejectTicket', (_event, input: ReleaseTicketDecisionInput) =>
    rejectReleaseTicket(input)
  )
  ipc.handle('releases:cancelTicket', (_event, ticketId: unknown) =>
    cancelReleaseTicket(requireId(ticketId, '工单 ID'))
  )

  ipc.handle('releases:freezeWindows', () => listReleaseFreezeWindows())
  ipc.handle('releases:saveFreezeWindow', (_event, input: ReleaseFreezeWindowInput) =>
    saveReleaseFreezeWindow(input)
  )
  ipc.handle('releases:removeFreezeWindow', (_event, id: unknown) =>
    removeReleaseFreezeWindow(requireId(id, '冻结窗口 ID'))
  )

  ipc.handle('releases:webhookConfig', () => getReleaseWebhookConfig())
  ipc.handle('releases:saveWebhookConfig', (_event, input: ReleaseWebhookConfigInput) =>
    saveReleaseWebhookConfig(input)
  )
  ipc.handle('releases:rotateWebhookToken', () => rotateReleaseWebhookToken())
  ipc.handle('releases:webhookLogs', (_event, limit?: number) =>
    listReleaseWebhookLogs(limit)
  )

  // 启动恢复：running 发布按部署记录改为终态，不自动续跑；Webhook 按配置恢复监听
  void initializeReleaseService().catch((error) => {
    console.error('发布记录恢复失败', error instanceof Error ? error.message : error)
  })
  void initializeReleaseWebhook().catch((error) => {
    console.error('Webhook 服务初始化失败', error instanceof Error ? error.message : error)
  })
}
