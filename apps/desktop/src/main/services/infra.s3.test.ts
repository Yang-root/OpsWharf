import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { S3Client } from '@aws-sdk/client-s3'
import type { InfraTarget } from './infra.model'
import { InfraCancelled } from './infra.model'
import { createStorage, deleteVersion, downloadObject, readStorage, uploadObjects } from './infra.s3'

let directory = ''
let client: S3Client
let target: Extract<InfraTarget, { type: 's3' }>
const objects = new Map<string, { content: Buffer; sha: string }>()
const calls: string[] = []
let sha = ''
let parts: Buffer[] = []
const etag = '"test"'
const server = createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://localhost')
  const key = url.pathname.split('/').slice(2).join('/')
  const query = url.searchParams
  const buffers: Buffer[] = []
  for await (const chunk of req) buffers.push(chunk)
  const body = Buffer.concat(buffers)
  const meta = String(req.headers['x-amz-meta-sha256'] ?? '')
  calls.push(req.method + ' ' + key)
  res.setHeader('ETag', etag)
  res.setHeader('x-amz-version-id', 'v1')
  if (query.has('list-type')) {
    res.end('<ListBucketResult><Contents><Key>example</Key><Size>1024</Size></Contents><IsTruncated>true</IsTruncated>' +
      '<NextContinuationToken>page2</NextContinuationToken></ListBucketResult>')
    return
  }
  if (req.method === 'POST' && query.has('uploads')) {
    sha = meta
    parts = []
    res.end('<InitiateMultipartUploadResult><UploadId>upload</UploadId></InitiateMultipartUploadResult>')
    return
  }
  if (req.method === 'PUT' && query.has('partNumber')) {
    parts.push(body)
    res.end()
    return
  }
  if (req.method === 'POST' || req.method === 'PUT') {
    if (req.headers['if-none-match'] !== '*' || objects.has(key)) {
      res.writeHead(412).end('<Error><Code>PreconditionFailed</Code></Error>')
      return
    }
    if (req.method === 'POST') {
      objects.set(key, { content: Buffer.concat(parts), sha })
      res.end('<CompleteMultipartUploadResult><ETag>&quot;test&quot;</ETag></CompleteMultipartUploadResult>')
    } else {
      objects.set(key, { content: body, sha: meta })
      res.end()
    }
    return
  }
  const item = objects.get(key)
  if (!item) {
    res.writeHead(404).end()
    return
  }
  if (req.method === 'DELETE') {
    if (query.get('versionId') === 'v1' && req.headers['if-match'] === etag) objects.delete(key)
    res.writeHead(204).end()
    return
  }
  res.setHeader('Content-Length', item.content.length)
  res.setHeader('x-amz-meta-sha256', item.sha)
  res.end(req.method === 'HEAD' ? undefined : item.content)
})

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ops-infra-'))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('未创建本地测试端点')
  target = { type: 's3', endpoint: 'http://127.0.0.1:' + address.port, scope: 'test-bucket', env: 'local',
    id: 'synthetic', writable: true, region: 'us-east-1', accessKey: 'sample', secretKey: 'sample' }
  client = createStorage(target)
})
afterAll(async () => {
  client?.destroy()
  server.close()
  if (directory && directory.startsWith(join(tmpdir(), 'ops-infra-'))) await rm(directory, { recursive: true, force: true })
})

const control = { confirm: vi.fn(async (_: string) => {}), progress: vi.fn() }
const download = { action: 'download' as const, profileId: 'synthetic', name: 'a.txt', etag, version: 'v1' }

describe('060 仅回环地址 S3 SDK 集成', () => {
  it('分页结果注明采样范围和容量', async () => {
    const data = await readStorage(target, { profileId: 'synthetic', kind: 'objects' }, client)
    expect(data.note).toContain('1.0 KiB')
    expect(data.cursor).toBe('page2')
  })
  it('审批取消时不发送上传请求', async () => {
    const path = join(directory, 'cancel')
    await writeFile(path, 'cancel')
    const count = calls.length
    await expect(uploadObjects(client, target, '', [path], {
      ...control, confirm: async () => { throw new InfraCancelled('取消') }
    })).rejects.toThrow('取消')
    expect(calls).toHaveLength(count)
  })
  it('单文件与 8 MiB 以上对象分片批量上传回读，禁止覆盖', async () => {
    const small = join(directory, 'a.txt')
    const large = join(directory, 'b.bin')
    await writeFile(small, 'data')
    const content = Buffer.alloc(8 * 1024 ** 2 + 123, 12)
    await writeFile(large, content)
    const result = await uploadObjects(client, target, '', [small, large], control)
    expect(result).toContain(createHash('sha256').update(content).digest('hex'))
    expect(parts).toHaveLength(2)
    expect(control.progress).toHaveBeenCalled()
    expect(control.confirm.mock.calls.at(-1)?.[0]).toContain('a.txt')
    expect(calls.filter((c) => c === 'GET b.bin')).toHaveLength(1)
    await expect(uploadObjects(client, target, '', [small], control)).rejects.toThrow('对象已存在')
  })
  it('下载验证 SHA-256 与落盘结果，文件名冲突不覆盖', async () => {
    const output = join(directory, 'download.bin')
    const result = await downloadObject(client, target, download, output, control)
    expect(result).toContain('落盘校验一致')
    expect(await readFile(output, 'utf8')).toBe('data')
    await writeFile(output, 'previous')
    await expect(downloadObject(client, target, download, output, control)).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(output, 'utf8')).toBe('previous')
  })
  it('摘要冲突时不发布文件，清理临时文件', async () => {
    objects.set('invalid', { content: Buffer.from('altered'), sha: 'a'.repeat(64) })
    await expect(downloadObject(client, target, { ...download, name: 'invalid' },
      join(directory, 'invalid.bin'), control)).rejects.toThrow('SHA-256 不符')
    expect((await readdir(directory)).some((path) => path.endsWith('.part') || path === 'invalid.bin')).toBe(false)
  })
  it('版本删除复查指定版本', async () => {
    objects.set('delete', { content: Buffer.alloc(0), sha: '' })
    const result = await deleteVersion(client, target, { ...download, name: 'delete', action: 'deleteVersion' }, control)
    expect(result).toContain('已确认指定版本不可见')
    expect(calls.slice(-3)).toEqual(['HEAD delete', 'DELETE delete', 'HEAD delete'])
  })
})
