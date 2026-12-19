import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir as mkdirLocal, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import type { SFTPWrapper } from 'ssh2'
import {
  chmodRemote,
  connect,
  deleteRemote,
  disconnect,
  mkdir,
  openRemoteFile,
  renameRemote,
  sftpDownload,
  sftpUpload,
  statRemote,
  writeConnectionFile
} from './ssh.service'

interface FakeNode {
  type: 'file' | 'dir'
  data?: Buffer
  mode?: number
}

class FakeSftp {
  nodes = new Map<string, FakeNode>([
    ['/', { type: 'dir' }],
    ['/opt', { type: 'dir' }],
    ['/opt/existing.txt', { type: 'file', data: Buffer.from('remote-content') }]
  ])

  realpath(path: string, callback: (error: Error | undefined, resolved?: string) => void): void {
    if (!this.nodes.has(path)) callback(Object.assign(new Error('No such file'), { code: 2 }))
    else callback(undefined, path)
  }

  stat(path: string, callback: (error: Error | undefined, stats?: unknown) => void): void {
    const node = this.nodes.get(path)
    if (!node) {
      callback(Object.assign(new Error('No such file'), { code: 2 }))
      return
    }
    callback(undefined, {
      isDirectory: () => node.type === 'dir',
      isFile: () => node.type === 'file',
      isSymbolicLink: () => false,
      size: node.data?.length ?? 0,
      mode: node.mode ?? (node.type === 'dir' ? 0o040755 : 0o100644),
      mtime: 1700000000,
      atime: 1700000001,
      uid: 1000,
      gid: 100
    })
  }

  lstat(path: string, callback: (error: Error | undefined, stats?: unknown) => void): void {
    this.stat(path, callback)
  }

  unlink(path: string, callback: (error?: Error | null) => void): void {
    const node = this.nodes.get(path)
    if (!node) {
      callback(Object.assign(new Error('No such file'), { code: 2 }))
      return
    }
    this.nodes.delete(path)
    callback(undefined)
  }

  rmdir(path: string, callback: (error?: Error | null) => void): void {
    const node = this.nodes.get(path)
    if (!node || node.type !== 'dir') {
      callback(Object.assign(new Error('Failure'), { code: 4 }))
      return
    }
    this.nodes.delete(path)
    callback(undefined)
  }

  rename(from: string, to: string, callback: (error?: Error | null) => void): void {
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
    const node = this.nodes.get(path)
    if (!node) {
      callback(Object.assign(new Error('No such file'), { code: 2 }))
      return
    }
    node.mode = mode
    this.chmodCalls.push({ path, mode })
    callback(undefined)
  }

  chmodCalls: { path: string; mode: number }[] = []

  mkdir(path: string, callback: (error?: Error | null) => void): void {
    if (this.nodes.has(path)) callback(Object.assign(new Error('Failure'), { code: 4 }))
    else {
      this.nodes.set(path, { type: 'dir' })
      callback(undefined)
    }
  }

  readdir(location: string, callback: (error: Error | undefined, list: unknown[]) => void): void {
    const prefix = location === '/' ? '/' : `${location}/`
    const entries: unknown[] = []
    for (const [key, node] of this.nodes) {
      if (!key.startsWith(prefix)) continue
      const rest = key.slice(prefix.length)
      if (!rest || rest.includes('/')) continue
      entries.push({
        filename: rest,
        longname: rest,
        attrs: {
          isDirectory: () => node.type === 'dir',
          isFile: () => node.type === 'file',
          isSymbolicLink: () => false,
          size: node.data?.length ?? 0,
          mtime: 0
        }
      })
    }
    callback(undefined, entries)
  }

  fastPut(
    localPath: string,
    remotePath: string,
    _options: unknown,
    callback: (error?: Error | null) => void
  ): void {
    void readFile(localPath).then(
      (data) => {
        this.nodes.set(remotePath, { type: 'file', data })
        callback(undefined)
      },
      (error: Error) => callback(error)
    )
  }

  fastGet(
    remotePath: string,
    localPath: string,
    optionsOrCallback: unknown,
    maybeCallback?: (error?: Error | null) => void
  ): void {
    const callback =
      typeof optionsOrCallback === 'function'
        ? (optionsOrCallback as (error?: Error | null) => void)
        : maybeCallback!
    const node = this.nodes.get(remotePath)
    if (!node || node.type !== 'file') {
      callback(Object.assign(new Error('No such file'), { code: 2 }))
      return
    }
    void writeFile(localPath, node.data ?? Buffer.alloc(0)).then(
      () => callback(undefined),
      (error: Error) => callback(error)
    )
  }
}

const fake = vi.hoisted(() => ({
  connect: vi.fn(),
  close: vi.fn(),
  mkdirSsh: vi.fn(),
  uploadSshFile: vi.fn(),
  downloadSshFile: vi.fn(),
  writeSshFile: vi.fn(),
  readMetrics: vi.fn(),
  tempRoot: '',
  openPath: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  app: { getPath: () => fake.tempRoot },
  shell: { openPath: fake.openPath }
}))
vi.mock('../ai/audit', () => ({ appendAiAudit: vi.fn() }))
vi.mock('../models/connection.repository', () => ({
  withConnections: (fn: (rows: unknown[]) => unknown) => fn([{ id: 'h', type: 'ssh', updatedAt: 'r1' }]),
  readConnections: vi.fn(),
  rememberHostKey: vi.fn()
}))
vi.mock('../models/secret.store', () => ({ getSecret: vi.fn(async () => 'fixture') }))
vi.mock('../connectors/ssh.connector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../connectors/ssh.connector')>()
  return {
    ...actual,
    connectSsh: fake.connect,
    closeSshSession: fake.close,
    mkdirSsh: fake.mkdirSsh,
    uploadSshFile: fake.uploadSshFile,
    downloadSshFile: fake.downloadSshFile,
    writeSshFile: fake.writeSshFile,
    readSshMetrics: fake.readMetrics,
    readSshLogTail: vi.fn(),
    probeHostKey: vi.fn()
  }
})

const sender = { id: 7, isDestroyed: () => false, send: vi.fn() } as unknown as WebContents
let localRoot = ''
let fakeSftp: FakeSftp
let activeSessions: string[] = []

beforeEach(async () => {
  vi.resetAllMocks()
  fake.readMetrics.mockResolvedValue({ load1: 0, cpuCount: 1, netRxBytes: 0, netTxBytes: 0 })
  fakeSftp = new FakeSftp()
  localRoot = await mkdtemp(join(tmpdir(), 'opswharf-091-'))
  fake.tempRoot = join(localRoot, 'temp')
  fake.openPath.mockResolvedValue('')
  fake.connect.mockImplementation(async () => ({
    client: { end: vi.fn() },
    stream: { write: vi.fn(), setWindow: vi.fn(), close: vi.fn() },
    sftp: fakeSftp as unknown as SFTPWrapper,
    homePath: '/root'
  }))
})

afterEach(async () => {
  for (const sessionId of activeSessions.splice(0)) await disconnect({ sessionId }, 7)
  await rm(localRoot, { recursive: true, force: true })
})

async function openSession(): Promise<string> {
  const session = await connect(
    { token: 'test-091', connectionId: 'h', cols: 80, rows: 24 },
    sender
  )
  activeSessions.push(session.sessionId)
  return session.sessionId
}

describe('SFTP 按登录账号权限访问（不限制 home）', () => {
  it('允许上传与下载 home 外目录（如 /opt）', async () => {
    const sessionId = await openSession()
    const localFile = join(localRoot, 'upload.txt')
    await writeFile(localFile, 'hello /opt')

    const upload = await sftpUpload(
      { sessionId, remoteDir: '/opt', localPaths: [localFile], transferId: 'transfer-091-upload' },
      sender
    )
    expect(upload).toMatchObject({ status: 'done', doneFiles: 1, failedFiles: 0 })
    expect(fakeSftp.nodes.get('/opt/upload.txt')?.data?.toString()).toBe('hello /opt')

    const targetDir = join(localRoot, 'download')
    await mkdirLocal(targetDir)
    const download = await sftpDownload(
      {
        sessionId,
        remotePaths: ['/opt/existing.txt'],
        localDir: targetDir,
        transferId: 'transfer-091-download'
      },
      sender
    )
    expect(download).toMatchObject({ status: 'done', doneFiles: 1, failedFiles: 0 })
    expect(await readFile(join(targetDir, 'existing.txt'), 'utf8')).toBe('remote-content')
  })

  it('允许在 home 外新建目录，但仍校验路径语法', async () => {
    const sessionId = await openSession()
    const created = await mkdir({ sessionId, remoteDir: '/opt', name: 'releases' }, 7)
    expect(created.path).toBe('/opt/releases')
    expect(fake.mkdirSsh).toHaveBeenCalledWith(fakeSftp, '/opt/releases')

    await expect(mkdir({ sessionId, remoteDir: 'opt', name: 'x' }, 7)).rejects.toThrow('/ 开头')
    await expect(mkdir({ sessionId, remoteDir: '/opt;rm', name: 'x' }, 7)).rejects.toThrow('不允许包含')
  })

  it('Agent 写文件工具仍保留 home 限制', async () => {
    await expect(writeConnectionFile('h', '/opt/agent.txt', 'x')).rejects.toThrow('仅限 home')
  })
})

describe('SFTP 远程右键操作服务入口（092）', () => {
  it('读取属性、重命名、修改权限与下载后打开文件', async () => {
    const sessionId = await openSession()

    const stat = await statRemote({ sessionId, remotePath: '/opt/existing.txt' }, 7)
    expect(stat).toMatchObject({
      path: '/opt/existing.txt',
      name: 'existing.txt',
      type: 'file',
      size: 14,
      mode: 0o100644,
      uid: 1000,
      gid: 100
    })

    const renamed = await renameRemote(
      { sessionId, remotePath: '/opt/existing.txt', newName: 'renamed.txt' },
      7
    )
    expect(renamed).toEqual({ path: '/opt/renamed.txt' })
    expect(fakeSftp.nodes.has('/opt/renamed.txt')).toBe(true)

    const chmod = await chmodRemote(
      { sessionId, remotePath: '/opt/renamed.txt', mode: 0o755 },
      7
    )
    expect(chmod).toEqual({ path: '/opt/renamed.txt', mode: 0o755 })
    expect(fakeSftp.chmodCalls).toEqual([{ path: '/opt/renamed.txt', mode: 0o755 }])

    const opened = await openRemoteFile({ sessionId, remotePath: '/opt/renamed.txt' }, 7)
    expect(fake.openPath).toHaveBeenCalledWith(opened.path)
    expect(await readFile(opened.path, 'utf8')).toBe('remote-content')
  })

  it('删除远程文件并拒绝根目录与非法参数', async () => {
    const sessionId = await openSession()
    fakeSftp.nodes.set('/opt/delete-me.txt', { type: 'file', data: Buffer.from('x') })
    const result = await deleteRemote({ sessionId, remotePaths: ['/opt/delete-me.txt'] }, 7)
    expect(result).toEqual({ deleted: 1, failed: 0, errors: [] })
    expect(fakeSftp.nodes.has('/opt/delete-me.txt')).toBe(false)

    await expect(deleteRemote({ sessionId, remotePaths: ['/'] }, 7)).rejects.toThrow('根目录')
    await expect(
      chmodRemote({ sessionId, remotePath: '/opt/a', mode: 0o10000 }, 7)
    ).rejects.toThrow('权限值')
    await expect(
      renameRemote({ sessionId, remotePath: '/opt/a', newName: '../b' }, 7)
    ).rejects.toThrow('路径分隔符')
    await expect(
      statRemote({ sessionId: 'missing', remotePath: '/opt/a' }, 7)
    ).rejects.toThrow('会话不存在')
  })
})
