import { describe, expect, it, vi } from 'vitest'
import { posix } from 'node:path'
import type { SFTPWrapper, Stats } from 'ssh2'
import {
  chmodRemotePath,
  deleteRemotePaths,
  MAX_DELETE_ENTRIES,
  renameRemotePath,
  statRemotePath
} from './sftp-ops'

interface Node {
  type: 'file' | 'dir' | 'link'
  size?: number
  mode: number
  mtime?: number
  atime?: number
  uid?: number
  gid?: number
  target?: string
}

function makeStats(node: Node): Stats {
  return {
    isDirectory: () => node.type === 'dir',
    isFile: () => node.type === 'file',
    isSymbolicLink: () => node.type === 'link',
    size: node.size ?? 0,
    mode: node.mode,
    mtime: node.mtime ?? 0,
    atime: node.atime ?? 0,
    uid: node.uid ?? 0,
    gid: node.gid ?? 0
  } as unknown as Stats
}

class FakeSftp {
  nodes = new Map<string, Node>()
  calls: string[] = []

  add(path: string, node: Node): this {
    this.nodes.set(path, node)
    return this
  }

  private withNode(
    path: string,
    callback: (error: Error | null | undefined, node?: Node) => void
  ): void {
    const node = this.nodes.get(path)
    if (!node) {
      const error = Object.assign(new Error('No such file'), { code: 2 })
      callback(error)
      return
    }
    callback(undefined, node)
  }

  lstat(path: string, callback: (error: Error | null | undefined, stats?: Stats) => void): void {
    this.withNode(path, (error, node) => callback(error, node ? makeStats(node) : undefined))
  }

  stat(path: string, callback: (error: Error | null | undefined, stats?: Stats) => void): void {
    this.lstat(path, callback)
  }

  readdir(path: string, callback: (error: Error | null | undefined, list?: { filename: string }[]) => void): void {
    const node = this.nodes.get(path)
    if (!node || node.type !== 'dir') {
      callback(Object.assign(new Error('Not a directory'), { code: 4 }))
      return
    }
    const list = [...this.nodes.keys()]
      .filter((key) => key !== path && posix.dirname(key) === path)
      .map((key) => ({ filename: posix.basename(key) }))
    callback(undefined, list)
  }

  unlink(path: string, callback: (error?: Error | null) => void): void {
    this.calls.push(`unlink:${path}`)
    if (!this.nodes.has(path)) {
      callback(Object.assign(new Error('No such file'), { code: 2 }))
      return
    }
    this.nodes.delete(path)
    callback(undefined)
  }

  rmdir(path: string, callback: (error?: Error | null) => void): void {
    this.calls.push(`rmdir:${path}`)
    this.nodes.delete(path)
    callback(undefined)
  }

  readlink(path: string, callback: (error: Error | null | undefined, target?: string) => void): void {
    this.withNode(path, (error, node) => callback(error, node?.target))
  }

  rename(from: string, to: string, callback: (error?: Error | null) => void): void {
    this.calls.push(`rename:${from}->${to}`)
    const node = this.nodes.get(from)
    if (!node) {
      callback(Object.assign(new Error('No such file'), { code: 2 }))
      return
    }
    this.nodes.delete(from)
    this.nodes.set(to, node)
    callback(undefined)
  }

  chmod(path: string, mode: number, callback: (error?: Error | null) => void): void {
    this.calls.push(`chmod:${path}:${mode.toString(8)}`)
    const node = this.nodes.get(path)
    if (!node) {
      callback(Object.assign(new Error('No such file'), { code: 2 }))
      return
    }
    node.mode = (node.mode & ~0o7777) | mode
    callback(undefined)
  }
}

function asSftp(fake: FakeSftp): SFTPWrapper {
  return fake as unknown as SFTPWrapper
}

describe('sftp-ops 远程文件操作', () => {
  it('递归删除目录与文件，符号链接仅删除自身且不跟随，单项失败不影响其余项', async () => {
    const fake = new FakeSftp()
      .add('/target.txt', { type: 'file', size: 6, mode: 0o100644 })
      .add('/link', { type: 'link', mode: 0o120777, target: '/target.txt' })
      .add('/dir', { type: 'dir', mode: 0o040755 })
      .add('/dir/a.txt', { type: 'file', size: 1, mode: 0o100644 })
      .add('/dir/sub', { type: 'dir', mode: 0o040755 })
      .add('/dir/sub/b.txt', { type: 'file', size: 1, mode: 0o100644 })

    const result = await deleteRemotePaths(asSftp(fake), ['/link', '/dir', '/missing'])

    expect(result.deleted).toBe(2)
    expect(result.failed).toBe(1)
    expect(result.errors).toEqual([{ name: '/missing', message: '目录不存在' }])
    expect(fake.nodes.has('/target.txt')).toBe(true)
    expect(fake.nodes.has('/link')).toBe(false)
    expect(fake.nodes.has('/dir')).toBe(false)
    expect(fake.nodes.has('/dir/a.txt')).toBe(false)
    expect(fake.nodes.has('/dir/sub')).toBe(false)
    expect(fake.nodes.has('/dir/sub/b.txt')).toBe(false)
    expect(fake.calls).toContain('unlink:/link')
    expect(fake.calls).toContain('rmdir:/dir/sub')
    expect(fake.calls).toContain('rmdir:/dir')
  })

  it('拒绝删除根目录', async () => {
    const fake = new FakeSftp().add('/', { type: 'dir', mode: 0o040755 })
    const result = await deleteRemotePaths(asSftp(fake), ['/'])
    expect(result.deleted).toBe(0)
    expect(result.failed).toBe(1)
    expect(result.errors[0]?.message).toBe('禁止删除根目录')
    expect(fake.calls).toEqual([])
  })

  it('超过单次删除条目上限时中止并记录失败', async () => {
    const fake = new FakeSftp().add('/big', { type: 'dir', mode: 0o040755 })
    for (let index = 0; index <= MAX_DELETE_ENTRIES; index += 1) {
      fake.add(`/big/f${index}`, { type: 'file', size: 0, mode: 0o100644 })
    }
    const result = await deleteRemotePaths(asSftp(fake), ['/big'])
    expect(result.deleted).toBe(0)
    expect(result.failed).toBe(1)
    expect(result.errors[0]?.message).toContain('上限')
    expect(fake.nodes.has('/big')).toBe(true)
  })

  it('读取属性与符号链接目标', async () => {
    const fake = new FakeSftp()
      .add('/data/file.txt', {
        type: 'file',
        size: 12,
        mode: 0o100644,
        mtime: 1700000000,
        atime: 1700000001,
        uid: 1000,
        gid: 100
      })
      .add('/data/link', { type: 'link', mode: 0o120777, target: 'file.txt', mtime: 1700000002 })

    const file = await statRemotePath(asSftp(fake), '/data/file.txt')
    expect(file).toMatchObject({
      path: '/data/file.txt',
      name: 'file.txt',
      type: 'file',
      size: 12,
      modifiedAt: 1700000000000,
      accessedAt: 1700000001000,
      mode: 0o100644,
      uid: 1000,
      gid: 100,
      isSymbolicLink: false,
      linkTarget: null
    })

    const link = await statRemotePath(asSftp(fake), '/data/link')
    expect(link).toMatchObject({
      name: 'link',
      type: 'link',
      isSymbolicLink: true,
      linkTarget: 'file.txt'
    })
  })

  it('同目录重命名并返回新路径', async () => {
    const fake = new FakeSftp().add('/opt/a.txt', { type: 'file', mode: 0o100644 })
    await expect(renameRemotePath(asSftp(fake), '/opt/a.txt', 'b.txt')).resolves.toBe('/opt/b.txt')
    expect(fake.nodes.has('/opt/b.txt')).toBe(true)
    expect(fake.nodes.has('/opt/a.txt')).toBe(false)

    fake.add('/rootfile', { type: 'file', mode: 0o100644 })
    await expect(renameRemotePath(asSftp(fake), '/rootfile', 'renamed')).resolves.toBe('/renamed')
    await expect(renameRemotePath(asSftp(fake), '/renamed', 'renamed')).resolves.toBe('/renamed')
  })

  it('修改权限并透传失败原因', async () => {
    const fake = new FakeSftp().add('/opt/run.sh', { type: 'file', mode: 0o100644 })
    await chmodRemotePath(asSftp(fake), '/opt/run.sh', 0o755)
    expect(fake.nodes.get('/opt/run.sh')?.mode).toBe(0o100755)
    await expect(chmodRemotePath(asSftp(fake), '/missing', 0o755)).rejects.toThrow('目录不存在')
  })

  it('lstat 不可用时回退 stat', async () => {
    const fake = new FakeSftp().add('/opt/a.txt', { type: 'file', mode: 0o100644 })
    const sftp = {
      lstat: (_path: string, callback: (error: Error) => void) =>
        callback(Object.assign(new Error('Operation unsupported'), { code: 8 })),
      stat: (path: string, callback: (error: Error | null | undefined, stats?: Stats) => void) =>
        fake.stat(path, callback)
    } as unknown as SFTPWrapper
    const stat = await statRemotePath(sftp, '/opt/a.txt')
    expect(stat.name).toBe('a.txt')
    expect(vi.isMockFunction(fake.lstat)).toBe(false)
  })
})
