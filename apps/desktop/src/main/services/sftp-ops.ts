import { posix } from 'node:path'
import type { SFTPWrapper, Stats } from 'ssh2'
import type {
  SshRemoteDeleteResult,
  SshRemoteStatResult,
  SshTransferIssue
} from '../../shared/api'
import { toFriendlySshSftpMessage } from '../connectors/ssh.connector'

/** 单次删除最多遍历的条目数，避免超大目录长时间阻塞。 */
export const MAX_DELETE_ENTRIES = 5000
/** 删除结果最多返回的错误明细条数。 */
const MAX_ISSUES = 20

function friendly(error: unknown): string {
  return toFriendlySshSftpMessage(error)
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return '操作失败'
}

function timeToMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return Math.floor(value * 1000)
}

function sftpLstat(sftp: SFTPWrapper, path: string): Promise<Stats> {
  return new Promise((resolve, reject) => {
    sftp.lstat(path, (error, stats) => {
      if (!error) {
        resolve(stats)
        return
      }
      // 少数服务端未实现 lstat 时回退普通 stat
      sftp.stat(path, (fallbackError, fallbackStats) => {
        if (fallbackError) reject(new Error(friendly(error)))
        else resolve(fallbackStats)
      })
    })
  })
}

function sftpReaddir(sftp: SFTPWrapper, path: string): Promise<{ filename: string }[]> {
  return new Promise((resolve, reject) => {
    sftp.readdir(path, (error, list) => {
      if (error) reject(new Error(friendly(error)))
      else resolve(list)
    })
  })
}

function sftpUnlink(sftp: SFTPWrapper, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.unlink(path, (error) => {
      if (error) reject(new Error(friendly(error)))
      else resolve()
    })
  })
}

function sftpRmdir(sftp: SFTPWrapper, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.rmdir(path, (error) => {
      if (error) reject(new Error(friendly(error)))
      else resolve()
    })
  })
}

function sftpReadlink(sftp: SFTPWrapper, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    sftp.readlink(path, (error, target) => {
      if (error) reject(new Error(friendly(error)))
      else resolve(target)
    })
  })
}

function sftpRename(sftp: SFTPWrapper, from: string, to: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.rename(from, to, (error) => {
      if (error) reject(new Error(friendly(error)))
      else resolve()
    })
  })
}

function sftpChmod(sftp: SFTPWrapper, path: string, mode: number): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.chmod(path, mode, (error) => {
      if (error) reject(new Error(friendly(error)))
      else resolve()
    })
  })
}

/** 递归删除远程路径：符号链接仅删除链接本身，顶层路径失败互不影响。 */
export async function deleteRemotePaths(
  sftp: SFTPWrapper,
  remotePaths: string[]
): Promise<SshRemoteDeleteResult> {
  let deleted = 0
  let failed = 0
  let visited = 0
  const errors: SshTransferIssue[] = []

  async function removeEntry(path: string): Promise<void> {
    visited += 1
    if (visited > MAX_DELETE_ENTRIES) {
      throw new Error(`单次删除条目超过上限（${MAX_DELETE_ENTRIES}）`)
    }
    const stats = await sftpLstat(sftp, path)
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      await sftpUnlink(sftp, path)
      return
    }
    const entries = await sftpReaddir(sftp, path)
    for (const entry of entries) {
      if (entry.filename === '.' || entry.filename === '..') continue
      if (!entry.filename || entry.filename.includes('/') || entry.filename.includes('\u0000')) {
        throw new Error('远端条目名称不合法，已停止删除')
      }
      await removeEntry(path === '/' ? `/${entry.filename}` : `${path}/${entry.filename}`)
    }
    await sftpRmdir(sftp, path)
  }

  for (const remotePath of remotePaths) {
    if (remotePath === '/') {
      failed += 1
      if (errors.length < MAX_ISSUES) errors.push({ name: '/', message: '禁止删除根目录' })
      continue
    }
    try {
      await removeEntry(remotePath)
      deleted += 1
    } catch (error) {
      failed += 1
      if (errors.length < MAX_ISSUES) {
        errors.push({ name: remotePath, message: errorMessage(error) })
      }
    }
  }

  return { deleted, failed, errors }
}

/** 读取远程条目元数据（不跟随符号链接）。 */
export async function statRemotePath(sftp: SFTPWrapper, path: string): Promise<SshRemoteStatResult> {
  const stats = await sftpLstat(sftp, path)
  const isSymbolicLink = typeof stats.isSymbolicLink === 'function' && stats.isSymbolicLink()
  const type = stats.isDirectory()
    ? 'dir'
    : stats.isFile()
      ? 'file'
      : isSymbolicLink
        ? 'link'
        : 'other'
  let linkTarget: string | null = null
  if (isSymbolicLink) {
    try {
      linkTarget = await sftpReadlink(sftp, path)
    } catch {
      linkTarget = null
    }
  }
  return {
    path,
    name: posix.basename(path) || '/',
    type,
    size: typeof stats.size === 'number' ? stats.size : 0,
    modifiedAt: timeToMs(stats.mtime),
    accessedAt: timeToMs(stats.atime),
    mode: typeof stats.mode === 'number' ? stats.mode : 0,
    uid: typeof stats.uid === 'number' ? stats.uid : 0,
    gid: typeof stats.gid === 'number' ? stats.gid : 0,
    isSymbolicLink,
    linkTarget
  }
}

/** 同目录重命名，返回新绝对路径。 */
export async function renameRemotePath(
  sftp: SFTPWrapper,
  path: string,
  newName: string
): Promise<string> {
  const parent = posix.dirname(path)
  const target = parent === '/' ? `/${newName}` : `${parent}/${newName}`
  if (target === path) return path
  await sftpRename(sftp, path, target)
  return target
}

export async function chmodRemotePath(
  sftp: SFTPWrapper,
  path: string,
  mode: number
): Promise<void> {
  await sftpChmod(sftp, path, mode)
}
