import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import {
  downloadRemotePaths,
  MAX_TRANSFER_FILES,
  uploadLocalPaths,
  type TransferProgress
} from './sftp-transfer'

interface FakeNode {
  type: 'file' | 'dir' | 'symlink' | 'other'
  data?: Buffer
}

function attrs(node: FakeNode): Record<string, unknown> {
  return {
    isDirectory: () => node.type === 'dir',
    isFile: () => node.type === 'file',
    isSymbolicLink: () => node.type === 'symlink',
    size: node.data?.length ?? 0,
    mtime: 0
  }
}

/** 以内存映射模拟 SFTP 服务端，只实现传输模块用到的 stat/mkdir/readdir/fastPut/fastGet。 */
class FakeSftp {
  nodes = new Map<string, FakeNode>([['/', { type: 'dir' }]])
  injected = new Map<string, { filename: string; node: FakeNode }[]>()
  failPut = new Set<string>()
  failGet = new Set<string>()
  calls: string[] = []

  addDir(path: string): void {
    this.nodes.set(path, { type: 'dir' })
  }

  addFile(path: string, content: string): void {
    this.nodes.set(path, { type: 'file', data: Buffer.from(content) })
  }

  addSymlink(path: string): void {
    this.nodes.set(path, { type: 'symlink' })
  }

  inject(dir: string, filename: string, node: FakeNode): void {
    const items = this.injected.get(dir) ?? []
    items.push({ filename, node })
    this.injected.set(dir, items)
  }

  stat(path: string, callback: (error: Error | undefined, stats?: unknown) => void): void {
    const node = this.nodes.get(path)
    if (!node) {
      callback(Object.assign(new Error('No such file'), { code: 2 }))
      return
    }
    callback(undefined, attrs(node))
  }

  mkdir(path: string, callback: (error?: Error | null) => void): void {
    this.calls.push(`mkdir:${path}`)
    if (this.nodes.has(path)) {
      callback(Object.assign(new Error('Failure'), { code: 4 }))
      return
    }
    this.nodes.set(path, { type: 'dir' })
    callback(undefined)
  }

  readdir(
    location: string,
    callback: (error: Error | undefined, list: unknown[]) => void
  ): void {
    const prefix = location === '/' ? '/' : `${location}/`
    const children = new Map<string, FakeNode>()
    for (const [key, node] of this.nodes) {
      if (!key.startsWith(prefix)) continue
      const rest = key.slice(prefix.length)
      if (!rest || rest.includes('/')) continue
      children.set(rest, node)
    }
    for (const item of this.injected.get(location) ?? []) {
      children.set(item.filename, item.node)
    }
    callback(
      undefined,
      Array.from(children.entries()).map(([filename, node]) => ({
        filename,
        longname: filename,
        attrs: attrs(node)
      }))
    )
  }

  fastPut(
    localPath: string,
    remotePath: string,
    options: { step?: (transferred: number, chunk: number, total: number) => void },
    callback: (error?: Error | null) => void
  ): void {
    this.calls.push(`put:${localPath}->${remotePath}`)
    if (this.failPut.has(remotePath)) {
      callback(new Error('Permission denied'))
      return
    }
    void readFile(localPath).then(
      (data) => {
        this.nodes.set(remotePath, { type: 'file', data })
        const size = data.length
        options.step?.(Math.floor(size / 2), Math.floor(size / 2), size)
        options.step?.(size, size, size)
        callback(undefined)
      },
      (error: Error) => callback(error)
    )
  }

  fastGet(
    remotePath: string,
    localPath: string,
    options: { step?: (transferred: number, chunk: number, total: number) => void },
    callback: (error?: Error | null) => void
  ): void {
    this.calls.push(`get:${remotePath}->${localPath}`)
    if (this.failGet.has(remotePath)) {
      callback(new Error('Permission denied'))
      return
    }
    const node = this.nodes.get(remotePath)
    if (!node || node.type !== 'file') {
      callback(Object.assign(new Error('No such file'), { code: 2 }))
      return
    }
    const data = node.data ?? Buffer.alloc(0)
    void writeFile(localPath, data).then(
      () => {
        options.step?.(Math.floor(data.length / 2), Math.floor(data.length / 2), data.length)
        options.step?.(data.length, data.length, data.length)
        callback(undefined)
      },
      (error: Error) => callback(error)
    )
  }

  asSftp(): SFTPWrapper {
    return this as unknown as SFTPWrapper
  }
}

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'opswharf-sftp-transfer-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('uploadLocalPaths', () => {
  it('递归上传目录、创建远端目录并跳过符号链接', async () => {
    const root = join(workspace, 'release')
    await mkdir(join(root, 'bin'), { recursive: true })
    await writeFile(join(root, 'app.conf'), 'port=8080')
    await writeFile(join(root, 'bin', 'start.sh'), '#!/bin/sh\necho ok\n')

    const outside = join(workspace, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'secret.txt'), 'secret')
    const link = join(root, 'linked')
    await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')

    const sftp = new FakeSftp()
    sftp.addDir('/home/ops')
    const progress: TransferProgress[] = []

    const outcome = await uploadLocalPaths(sftp.asSftp(), [root], '/home/ops', {
      onProgress: (snapshot) => progress.push(snapshot)
    })

    expect(outcome).toMatchObject({
      totalFiles: 2,
      doneFiles: 2,
      failedFiles: 0,
      skippedFiles: 1
    })
    expect(outcome.skipped[0].name).toContain('linked')
    expect(outcome.skipped[0].message).toContain('跳过')
    expect(sftp.nodes.get('/home/ops/release')?.type).toBe('dir')
    expect(sftp.nodes.get('/home/ops/release/bin')?.type).toBe('dir')
    expect(sftp.nodes.get('/home/ops/release/app.conf')?.data?.toString()).toBe('port=8080')
    expect(sftp.nodes.get('/home/ops/release/bin/start.sh')?.data?.toString()).toContain('echo ok')
    expect([...sftp.nodes.keys()].some((key) => key.includes('linked') || key.includes('secret'))).toBe(false)
    expect(progress.some((item) => item.transferred > 0 && item.total > 0)).toBe(true)
    expect(progress.at(-1)?.doneFiles).toBe(2)
    await rmdir(link)
  })

  it('单文件失败不中断其余文件并记录失败明细', async () => {
    const dir = join(workspace, 'files')
    await mkdir(dir)
    const first = join(dir, 'a.txt')
    const second = join(dir, 'b.txt')
    await writeFile(first, 'aaa')
    await writeFile(second, 'bbb')

    const sftp = new FakeSftp()
    sftp.addDir('/home/ops')
    sftp.failPut.add('/home/ops/a.txt')

    const outcome = await uploadLocalPaths(sftp.asSftp(), [first, second], '/home/ops')

    expect(outcome).toMatchObject({ totalFiles: 2, doneFiles: 1, failedFiles: 1, skippedFiles: 0 })
    expect(outcome.errors[0]).toEqual({ name: 'a.txt', message: '没有权限访问该目录' })
    expect(sftp.nodes.get('/home/ops/b.txt')?.data?.toString()).toBe('bbb')
    expect(sftp.nodes.get('/home/ops/a.txt')).toBeUndefined()
  })

  it('本地路径不存在时记录失败而不抛异常', async () => {
    const sftp = new FakeSftp()
    sftp.addDir('/home/ops')

    const outcome = await uploadLocalPaths(
      sftp.asSftp(),
      [join(workspace, 'missing.txt')],
      '/home/ops'
    )

    expect(outcome).toMatchObject({ totalFiles: 0, doneFiles: 0, failedFiles: 1 })
    expect(outcome.errors[0].message).toContain('不存在')
  })

  it('会话断开后在下一个文件前中止', async () => {
    const dir = join(workspace, 'two')
    await mkdir(dir)
    const first = join(dir, 'a.txt')
    const second = join(dir, 'b.txt')
    await writeFile(first, 'a')
    await writeFile(second, 'b')

    const sftp = new FakeSftp()
    sftp.addDir('/home/ops')
    let cancelled = false

    await expect(
      uploadLocalPaths(sftp.asSftp(), [first, second], '/home/ops', {
        onProgress: (snapshot) => {
          if (snapshot.doneFiles === 1) cancelled = true
        },
        isCancelled: () => cancelled
      })
    ).rejects.toThrow('传输已中止')
    expect(sftp.nodes.get('/home/ops/a.txt')).toBeDefined()
    expect(sftp.nodes.get('/home/ops/b.txt')).toBeUndefined()
  })

  it('超过单次文件上限直接拒绝', async () => {
    const dir = join(workspace, 'many')
    await mkdir(dir)
    await Promise.all(
      Array.from({ length: MAX_TRANSFER_FILES + 1 }, (_, index) =>
        writeFile(join(dir, `f${index}.txt`), '')
      )
    )

    const sftp = new FakeSftp()
    sftp.addDir('/home/ops')

    await expect(uploadLocalPaths(sftp.asSftp(), [dir], '/home/ops')).rejects.toThrow(
      `最多 ${MAX_TRANSFER_FILES}`
    )
    expect(sftp.calls).toHaveLength(0)
  }, 30000)
})

describe('downloadRemotePaths', () => {
  it('递归下载目录、跳过符号链接与非法名称并覆盖同名文件', async () => {
    const sftp = new FakeSftp()
    sftp.addDir('/home/ops')
    sftp.addDir('/home/ops/logs')
    sftp.addDir('/home/ops/logs/old')
    sftp.addFile('/home/ops/logs/app.log', 'new-line')
    sftp.addFile('/home/ops/logs/old/2025.log', 'history')
    sftp.addSymlink('/home/ops/logs/latest')
    sftp.inject('/home/ops/logs', '../evil.txt', { type: 'file', data: Buffer.from('x') })

    const target = join(workspace, 'downloads')
    await mkdir(target)
    await writeFile(join(target, 'logs_app.log'), 'keep')
    await writeFile(join(target, 'app.log'), 'old')

    const progress: TransferProgress[] = []
    const outcome = await downloadRemotePaths(sftp.asSftp(), ['/home/ops/logs'], target, {
      onProgress: (snapshot) => progress.push(snapshot)
    })

    expect(outcome).toMatchObject({
      totalFiles: 2,
      doneFiles: 2,
      failedFiles: 0,
      skippedFiles: 2
    })
    expect(outcome.skipped.map((item) => item.message)).toEqual(
      expect.arrayContaining([expect.stringContaining('符号链接'), expect.stringContaining('不合法')])
    )
    expect(await readFile(join(target, 'logs', 'app.log'), 'utf8')).toBe('new-line')
    expect(await readFile(join(target, 'logs', 'old', '2025.log'), 'utf8')).toBe('history')
    expect(await readFile(join(target, 'app.log'), 'utf8')).toBe('old')
    expect(await readFile(join(workspace, 'evil.txt'), 'utf8').catch(() => null)).toBeNull()
    expect(progress.at(-1)?.doneFiles).toBe(2)
  })

  it('单文件失败不中断其余文件并记录失败明细', async () => {
    const sftp = new FakeSftp()
    sftp.addDir('/home/ops')
    sftp.addDir('/home/ops/data')
    sftp.addFile('/home/ops/data/a.txt', 'a')
    sftp.addFile('/home/ops/data/b.txt', 'b')
    sftp.failGet.add('/home/ops/data/a.txt')

    const target = join(workspace, 'partial')
    await mkdir(target)
    const outcome = await downloadRemotePaths(sftp.asSftp(), ['/home/ops/data'], target)

    expect(outcome).toMatchObject({ totalFiles: 2, doneFiles: 1, failedFiles: 1, skippedFiles: 0 })
    expect(outcome.errors[0]).toEqual({ name: 'data/a.txt', message: '没有权限访问该目录' })
    expect(await readFile(join(target, 'data', 'b.txt'), 'utf8')).toBe('b')
  })

  it('远端路径不存在时记录失败', async () => {
    const sftp = new FakeSftp()
    sftp.addDir('/home/ops')
    const target = join(workspace, 'missing')
    await mkdir(target)

    const outcome = await downloadRemotePaths(sftp.asSftp(), ['/home/ops/none.log'], target)

    expect(outcome).toMatchObject({ totalFiles: 0, doneFiles: 0, failedFiles: 1 })
    expect(outcome.errors[0].name).toBe('none.log')
  })
})
