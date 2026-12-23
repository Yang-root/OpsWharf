import { assertInScope } from '../../scope'
import { isWriteToolDenied } from '../../governance.model'
import type { OpsToolOptions } from './context'

export function sshGuard(options: OpsToolOptions, id: string, write?: string) {
  const revision = options.scopeRevision?.(id)
  const signal = options.taskSignal?.()
  const check = () => {
    assertInScope(options.scope(), id)
    if (!revision || options.scopeRevision?.(id) !== revision || options.taskSignal?.() !== signal)
      throw Error('SSH 任务范围或目标已变化，请重新选择连接')
    if (signal?.aborted) throw Error('任务已取消，若已提交请核对远程状态')
    if (!write) return
    const policy = options.getPolicy?.()
    const block = options.taskWriteBlock?.()
    if (block) throw Error(block)
    if (policy && (isWriteToolDenied(policy, write) ||
      (['ops_file_apply', 'ops_file_restore'].includes(write) && isWriteToolDenied(policy, 'ops_sftp_write')) ||
      (write === 'ops_sftp_write' && isWriteToolDenied(policy, 'ops_file_apply'))))
      throw Error('SSH 写入已被本地治理策略禁用')
  }
  check()
  return { revision: revision!, signal, check }
}
