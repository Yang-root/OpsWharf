import type { IpcMain } from 'electron'
import type {
  ReleaseApplicationInput,
  ReleaseExecuteInput,
  ReleasePreviewInput
} from '../../shared/api'
import {
  executeRelease,
  executeRollback,
  getRelease,
  initializeReleaseService,
  listReleaseApplications,
  listReleases,
  prepareRelease,
  prepareRollback,
  removeReleaseApplication,
  saveReleaseApplication
} from '../services/release.service'

export function registerReleaseController(ipc: IpcMain): void {
  ipc.handle('releases:applications', () => listReleaseApplications())
  ipc.handle('releases:saveApplication', (_event, input: ReleaseApplicationInput) =>
    saveReleaseApplication(input)
  )
  ipc.handle('releases:removeApplication', (_event, id: unknown) => {
    if (typeof id !== 'string' || !id.trim()) throw new Error('应用 ID 不能为空')
    return removeReleaseApplication(id.trim())
  })
  ipc.handle('releases:prepare', (_event, input: ReleasePreviewInput) => prepareRelease(input))
  ipc.handle('releases:execute', (_event, input: ReleaseExecuteInput) => executeRelease(input))
  ipc.handle('releases:prepareRollback', (_event, applicationId: unknown) => {
    if (typeof applicationId !== 'string' || !applicationId.trim()) {
      throw new Error('应用 ID 不能为空')
    }
    return prepareRollback(applicationId.trim())
  })
  ipc.handle('releases:executeRollback', (_event, input: ReleaseExecuteInput) =>
    executeRollback(input)
  )
  ipc.handle('releases:list', (_event, applicationId?: string, limit?: number) =>
    listReleases(applicationId, limit)
  )
  ipc.handle('releases:detail', (_event, releaseId: unknown) => {
    if (typeof releaseId !== 'string' || !releaseId.trim()) throw new Error('发布 ID 不能为空')
    return getRelease(releaseId.trim())
  })

  // 启动恢复：running 发布按部署记录改为终态，不自动续跑
  void initializeReleaseService().catch((error) => {
    console.error('发布记录恢复失败', error instanceof Error ? error.message : error)
  })
}
