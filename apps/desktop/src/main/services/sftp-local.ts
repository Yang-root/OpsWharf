import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SshLocalDirEntry, SshLocalListDirResult } from '../../shared/api'
import { assertLocalPath } from './ssh-guard'

/** 本地目录最多返回的条目数，避免超大目录阻塞界面与 IPC。 */
export const MAX_LOCAL_ENTRIES = 1000

/** 解析本地目录：统一 realpath 后再确认是目录，拒绝文件与不存在的路径。 */
export async function resolveLocalDirectory(input: string): Promise<string> {
  const cleaned = assertLocalPath(input)
  let resolved: string
  try {
    resolved = await realpath(cleaned)
  } catch {
    throw new Error('本地目录不存在或无法访问')
  }
  const info = await stat(resolved).catch(() => null)
  if (!info || !info.isDirectory()) throw new Error('本地路径不是目录')
  return resolved
}

export function localParentPath(path: string): string {
  const parent = dirname(path)
  return parent === path ? path : parent
}

/** 列出本地目录：目录优先、名称排序，元数据读取失败保留基础条目。 */
export async function listLocalDirectory(
  inputPath: string | undefined,
  home: string,
  maxEntries = MAX_LOCAL_ENTRIES
): Promise<SshLocalListDirResult> {
  const homeDir = await resolveLocalDirectory(home)
  const target = inputPath && inputPath.trim() ? inputPath : homeDir
  const resolved = await resolveLocalDirectory(target)

  let dirents
  try {
    dirents = await readdir(resolved, { withFileTypes: true })
  } catch {
    throw new Error('本地目录无法读取')
  }

  const truncated = dirents.length > maxEntries
  const limited = dirents.slice(0, maxEntries)
  const entries: SshLocalDirEntry[] = await Promise.all(
    limited.map(async (item) => {
      const type: SshLocalDirEntry['type'] = item.isDirectory()
        ? 'dir'
        : item.isFile()
          ? 'file'
          : item.isSymbolicLink()
            ? 'link'
            : 'other'
      let size = 0
      let modifiedAt: number | null = null
      try {
        const info = await lstat(join(resolved, item.name))
        size = info.size
        modifiedAt = Number.isFinite(info.mtimeMs) ? Math.floor(info.mtimeMs) : null
      } catch {
        // 元数据不可读时保留名称与类型，避免整个列表失败
      }
      return { name: item.name, type, size, modifiedAt }
    })
  )

  entries.sort((a, b) => {
    if (a.type === 'dir' && b.type !== 'dir') return -1
    if (a.type !== 'dir' && b.type === 'dir') return 1
    return a.name.localeCompare(b.name)
  })

  return {
    path: resolved,
    parent: localParentPath(resolved),
    home: homeDir,
    entries,
    truncated
  }
}
