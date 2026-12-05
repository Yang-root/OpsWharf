import type { IpcMain } from 'electron'
import type { AttachmentFileInput, AttachmentPickInput } from '../../shared/api'
import { importFiles, pickFiles, removeAttachment } from '../services/attachment.service'

export function registerAttachmentController(ipc: IpcMain): void {
  ipc.handle('attachments:pick', (_event, input?: AttachmentPickInput) => pickFiles(input))
  ipc.handle('attachments:add', (_event, input: { files?: AttachmentFileInput[] }) => {
    const files = Array.isArray(input?.files) ? input.files : []
    if (files.length === 0) return []
    return importFiles(files)
  })
  ipc.handle('attachments:remove', (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('附件 ID 不合法')
    return removeAttachment(id)
  })
}
