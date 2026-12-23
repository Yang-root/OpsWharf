import { app, safeStorage } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ScriptRunPreview } from '../../shared/api'

/** Store the precise approved program separately from the model-visible audit summary. */
export async function archiveAgentCommand(runId: string, approvalId: string, preview: ScriptRunPreview) {
  if (!/^[a-f0-9-]{36}$/.test(runId) || !approvalId) throw Error('脚本审计标识无效')
  if (!await safeStorage.isAsyncEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'))
    throw Error('系统加密不可用，不能安全归档脚本，已取消执行')
  const dir = join(app.getPath('userData'), 'ssh-command-audit')
  const ciphertext = await safeStorage.encryptStringAsync(JSON.stringify({
    version: 1, at: new Date().toISOString(), runId, approvalId, preview
  }))
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(dir, runId + '.enc'), ciphertext, { mode: 0o600, flag: 'wx' })
}
