import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand,
  GetBucketLifecycleConfigurationCommand, GetBucketPolicyStatusCommand, GetBucketVersioningCommand,
  GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, ListObjectVersionsCommand,
  PutObjectCommand, S3Client, UploadPartCommand
} from '@aws-sdk/client-s3'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { link, lstat, open, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import type { InfraAction, InfraRead, InfraRow, InfraSnapshot } from '../../shared/infra'
import { ensure, InfraError, safeText, validObject, type InfraControl, type InfraTarget } from './infra.model'

type Storage = Extract<InfraTarget, { type: 's3' }>
const MAX_FILE = 4 * 1024 ** 3
const PART = 8 * 1024 ** 2
const MAX_BATCH = 8 * 1024 ** 3
const request = () => ({ abortSignal: AbortSignal.timeout(60_000) })

export function createStorage(target: Storage) {
  return new S3Client({
    region: target.region, endpoint: target.endpoint, forcePathStyle: true,
    credentials: { accessKeyId: target.accessKey, secretAccessKey: target.secretKey },
    maxAttempts: 1, followRegionRedirects: false, requestChecksumCalculation: 'WHEN_REQUIRED',
    requestHandler: { connectionTimeout: 8000, requestTimeout: 30000, throwOnRequestTimeout: true }
  })
}

function human(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB'
  return (bytes / 1024 ** 2).toFixed(2) + ' MiB'
}

function digestValue(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : undefined
}

function safeVersion(value?: string) {
  ensure(value === undefined || safeText(value), '对象版本不可显示')
  return value
}

export function describeStorageError(error: unknown): string {
  if (error instanceof InfraError) return error.message
  const code = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode
  if (code === 401 || code === 403) return '访问被拒绝，请核对存储凭据和桶权限'
  if (code === 404) return '未找到目标桶、对象、版本或相应配置'
  if (code === 409 || code === 412) return '对象已存在或版本已变化，请刷新，未重试'
  if (error instanceof Error && /Timeout|Abort/.test(error.name)) return '对象存储请求超时，请核查远端状态'
  if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') return '本地文件已存在，请另选文件名'
  return '对象存储操作失败，请检查网络、权限、服务兼容性和本地文件'
}

async function governance(client: S3Client, Bucket: string) {
  const rows: InfraRow[] = []
  const inspect = async (name: string, action: () => Promise<InfraRow>) => {
    try { rows.push(await action()) }
    catch (error) { rows.push({ name, state: '未知', detail: describeStorageError(error), warning: true }) }
  }
  await inspect('版本控制', async () => {
    const v = await client.send(new GetBucketVersioningCommand({ Bucket }), request())
    return { name: '版本控制', state: v.Status || '未启用', detail: 'MFA 删除 · ' + (v.MFADelete || '未报告') }
  })
  await inspect('公开访问', async () => {
    const p = await client.send(new GetBucketPolicyStatusCommand({ Bucket }), request())
    const status = p.PolicyStatus?.IsPublic
    return { name: '公开访问', state: status === false ? '非公开' : status ? '公开' : '未知',
      detail: '以桶策略状态为准，未覆盖所有 IAM / ACL 权限', warning: status !== false }
  })
  await inspect('生命周期', async () => {
    const result = await client.send(new GetBucketLifecycleConfigurationCommand({ Bucket }), request())
    const rules = result.Rules ?? []
    return { name: '生命周期', state: rules.length + ' 条规则',
      detail: rules.slice(0, 50).map((r, i) => [
        r.ID && safeText(r.ID, 256) ? r.ID : '#' + (i + 1), r.Status,
        r.Expiration?.Days && r.Expiration.Days + ' 天过期',
        r.Expiration?.Date?.toISOString(), r.NoncurrentVersionExpiration?.NoncurrentDays &&
          '历史版本 ' + r.NoncurrentVersionExpiration.NoncurrentDays + ' 天'
      ].filter(Boolean).join(' · ')).join('\n') || '无规则' }
  })
  return rows
}

export async function readStorage(target: Storage, input: InfraRead, client: S3Client): Promise<InfraSnapshot> {
  const Bucket = target.scope
  const Prefix = input.filter || ''
  const done = (rows: InfraRow[], note: string, cursor?: string) => ({ rows, note, cursor, at: new Date().toISOString() })
  if (input.kind === 'governance') return done(await governance(client, Bucket), '独立采集三项配置，采集失败时请核对权限与服务兼容性')
  if (input.kind === 'metadata') {
    const h = await client.send(new HeadObjectCommand({ Bucket, Key: Prefix, VersionId: input.version }), request())
    const digest = digestValue(h.Metadata?.sha256)
    const type = h.ContentType?.split(';')[0]
    return done([{ name: Prefix, state: human(h.ContentLength ?? 0), etag: safeVersion(h.ETag), version: safeVersion(h.VersionId),
      time: h.LastModified?.toISOString(), detail: [
        type && /^[\w+.-]+\/[\w+.-]+$/.test(type) && type, h.StorageClass, h.ServerSideEncryption,
        'ETag ' + (h.ETag || '未知'), '元数据 SHA-256 ' + (digest || '未提供')
      ].filter(Boolean).join(' · ') }], '元数据来自服务端，需下载后验证内容')
  }
  let cursor: string | undefined
  let bytes = 0
  const rows: InfraRow[] = []
  const add = (o: { Key?: string; Size?: number; LastModified?: Date; VersionId?: string; ETag?: string; IsLatest?: boolean }, marker = false) => {
    ensure(validObject(o.Key) && o.Key, '该页包含不支持的对象路径')
    bytes += o.Size ?? 0
    rows.push({ name: o.Key, state: marker ? '删除标记' : human(o.Size ?? 0), version: safeVersion(o.VersionId),
      etag: safeVersion(o.ETag), time: o.LastModified?.toISOString(), warning: marker,
      detail: [o.IsLatest && '当前版本', o.VersionId || o.ETag].filter(Boolean).join(' · ') })
  }
  if (input.kind === 'objects') {
    const listed = await client.send(new ListObjectsV2Command({
      Bucket, Prefix, MaxKeys: 100, ContinuationToken: input.cursor
    }), request())
    listed.Contents?.forEach((o) => add(o))
    if (listed.IsTruncated) {
      ensure(listed.NextContinuationToken, '列表未取全且服务未返回分页标识')
      cursor = listed.NextContinuationToken
    }
  } else {
    let marker: { key: string; version?: string } | undefined
    if (input.cursor) {
      marker = JSON.parse(Buffer.from(input.cursor, 'base64url').toString())
      ensure(marker && validObject(marker.key) && marker.key.startsWith(Prefix) &&
        (!marker.version || safeText(marker.version)), '分页标识失效')
    }
    const listed = await client.send(new ListObjectVersionsCommand({
      Bucket, Prefix, MaxKeys: 100, KeyMarker: marker?.key, VersionIdMarker: marker?.version
    }), request())
    listed.Versions?.forEach((o) => add(o))
    listed.DeleteMarkers?.forEach((o) => add(o, true))
    if (listed.IsTruncated) {
      ensure(listed.NextKeyMarker, '版本列表未取全且服务未返回分页标识')
      cursor = Buffer.from(JSON.stringify({ key: listed.NextKeyMarker, version: listed.NextVersionIdMarker })).toString('base64url')
    }
  }
  return done(rows, '本页 ' + rows.length + ' 项 · ' + human(bytes) + '，仅统计当前页对象大小' + (cursor ? '，还有后续结果' : ''), cursor)
}

// 一次仅在内存保留一个分片。读取不足时继续补齐，避免产生小于 5 MiB 的中间分片。
async function* parts(file: FileHandle, size: number) {
  for (let start = 0; start < size; start += PART) {
    const buffer = Buffer.allocUnsafe(Math.min(PART, size - start))
    let offset = 0
    while (offset < buffer.length) {
      const result = await file.read(buffer, offset, buffer.length - offset, start + offset)
      ensure(result.bytesRead, '读取期间文件变更，已停止')
      offset += result.bytesRead
    }
    yield buffer
  }
}

async function hashFile(file: FileHandle, size: number) {
  const hash = createHash('sha256')
  for await (const chunk of parts(file, size)) hash.update(chunk)
  ensure((await file.stat()).size === size, '文件大小已变化，请重新选择')
  return hash.digest('hex')
}

async function getVerified(client: S3Client, location: { Bucket: string; Key: string; VersionId?: string }, size: number,
  etag: string, expected: string | undefined, write?: FileHandle, progress?: (bytes: number) => void) {
  ensure(size >= 0 && size <= MAX_FILE && etag, '对象超过 4 GiB 或缺少校验标识')
  const stream = await client.send(new GetObjectCommand({ ...location, IfMatch: etag }), {
    abortSignal: AbortSignal.timeout(20 * 60_000)
  })
  const body = stream.Body
  ensure(body && Symbol.asyncIterator in body, '对象服务未返回数据流')
  const digest = createHash('sha256')
  let count = 0
  try {
    for await (const chunk of body as AsyncIterable<Uint8Array>) {
      count += chunk.length
      ensure(count <= size, '对象内容超过声明大小')
      digest.update(chunk)
      if (write) {
        let written = 0
        while (written < chunk.length) {
          const { bytesWritten } = await write.write(chunk, written, chunk.length - written)
          ensure(bytesWritten, '本地文件写入失败')
          written += bytesWritten
        }
      }
      progress?.(count)
    }
  } finally {
    if ('destroy' in body && typeof body.destroy === 'function') body.destroy()
  }
  const value = digest.digest('hex')
  ensure(count === size && (!expected || value === expected), '文件长度或 SHA-256 不符，请人工核查')
  return value
}

export async function downloadObject(client: S3Client, target: Storage, input: Extract<InfraAction, { action: 'download' }>,
  output: string, control: InfraControl) {
  const location = { Bucket: target.scope, Key: input.name, VersionId: input.version }
  const meta = await client.send(new HeadObjectCommand({ ...location, IfMatch: input.etag }), request())
  const size = meta.ContentLength
  ensure(size !== undefined && size <= MAX_FILE && meta.ETag === input.etag, '对象超过 4 GiB 或内容已变化')
  const expected = digestValue(meta.Metadata?.sha256)
  await control.confirm('下载 ' + input.name + ' · ' + human(size) + '\n版本 ' + (input.version || input.etag) +
    '\n保存到 ' + output + '\nSHA-256 ' + (expected || '服务端未提供，将核对长度、ETag 并计算本地摘要'))
  const tmp = join(dirname(output), '.' + randomUUID() + '.part')
  const file = await open(tmp, 'wx+', 0o600)
  try {
    const sha = await getVerified(client, location, size, input.etag, expected, file,
      (bytes) => control.progress(bytes / Math.max(size, 1) * 100, '下载中 ' + human(bytes)))
    await file.sync()
    ensure(await hashFile(file, size) === sha, '下载文件落盘校验失败')
    await file.close()
    // 利用同目录硬链接原子发布，避免覆盖现有文件。
    try {
      await link(tmp, output)
    } catch (error) {
      // Windows 的 link 在目标文件已存在时返回 EISDIR，统一成 EEXIST 以复用冲突提示。
      if ((error as NodeJS.ErrnoException)?.code === 'EISDIR') {
        throw Object.assign(new Error('本地文件已存在，请另选文件名'), { code: 'EEXIST' })
      }
      throw error
    }
    return '下载完成 · ' + (expected ? '远端 SHA-256 与落盘校验一致' : '长度与落盘校验通过，远端无 SHA-256') + ' · ' + sha
  } finally {
    await file.close().catch(() => {})
    await unlink(tmp).catch(() => {})
  }
}

async function putFile(client: S3Client, file: FileHandle, location: { Bucket: string; Key: string },
  size: number, sha: string, progress: (bytes: number) => void) {
  const base = { ...location, Metadata: { sha256: sha } }
  if (size <= PART) {
    const buffer = size === 0 ? Buffer.alloc(0) : (await parts(file, size).next()).value
    ensure(buffer && createHash('sha256').update(buffer).digest('hex') === sha, '文件内容已变化')
    const result = await client.send(new PutObjectCommand({ ...base, Body: buffer, IfNoneMatch: '*' }), request())
    progress(size)
    return result
  }
  const created = await client.send(new CreateMultipartUploadCommand(base), request())
  const UploadId = created.UploadId
  ensure(UploadId, '服务端未返回分片上传 ID')
  try {
    const Parts: { ETag: string; PartNumber: number }[] = []
    const hash = createHash('sha256')
    for await (const Body of parts(file, size)) {
      hash.update(Body)
      const PartNumber = Parts.length + 1
      const { ETag } = await client.send(new UploadPartCommand({ ...location, Body, UploadId, PartNumber }), request())
      ensure(ETag, '分片未确认')
      Parts.push({ ETag, PartNumber })
      progress(Math.min(Parts.length * PART, size))
    }
    ensure(hash.digest('hex') === sha && (await file.stat()).size === size, '源文件与审批版本不同，已停止')
    return await client.send(new CompleteMultipartUploadCommand({
      ...location, UploadId, MultipartUpload: { Parts }, IfNoneMatch: '*'
    }), request())
  } catch (error) {
    try {
      await client.send(new AbortMultipartUploadCommand({ ...location, UploadId }), request())
    } catch {
      throw new InfraError('上传未确认，分片清理结果未知，请检查桶中未完成任务')
    }
    throw error
  }
}

export async function uploadObjects(client: S3Client, target: Storage, prefix: string, paths: string[], control: InfraControl) {
  ensure(paths.length > 0 && paths.length <= 10, '单批允许 1 至 10 个文件')
  const files: { Key: string; path: string; size: number; sha: string }[] = []
  let total = 0
  for (const path of paths) {
    const Key = [prefix.replace(/\/+$/, ''), basename(path)].filter(Boolean).join('/')
    ensure(validObject(Key) && !files.some((f) => f.Key === Key), '对象名无效或本批存在同名对象')
    const stat = await lstat(path)
    ensure(stat.isFile() && stat.size <= MAX_FILE && total + stat.size <= MAX_BATCH, '仅限常规文件，单个 ≤ 4 GiB，单批 ≤ 8 GiB')
    total += stat.size
    const file = await open(path, 'r')
    try {
      const sha = await hashFile(file, stat.size)
      files.push({ Key, path, size: stat.size, sha })
    } finally { await file.close() }
  }
  const details = files.map((f) => f.Key + ' · ' + human(f.size) + '\nSHA-256 ' + f.sha)
  await control.confirm('仅新增对象，逐个回读校验，失败停止。不撤销已验证的对象。\n' + details.join('\n'))
  let done = 0
  const manifests: string[] = []
  for (const f of files) {
    const location = { Bucket: target.scope, Key: f.Key }
    const file = await open(f.path, 'r')
    try {
      const update = (bytes: number, phase: string) =>
        control.progress((done * 2 + bytes) / Math.max(total * 2, 1) * 100, phase + ' ' + f.Key + ' · 已验证 ' + manifests.length + '/' + files.length)
      const result = await putFile(client, file, location, f.size, f.sha, (bytes) => update(bytes, '上传'))
      ensure(result.ETag, '上传响应缺少 ETag，请核查对象')
      await getVerified(client, { ...location, VersionId: result.VersionId }, f.size, result.ETag, f.sha,
        undefined, (bytes) => update(f.size + bytes, '回读校验'))
      done += f.size
      manifests.push(f.Key + ' · ' + (safeVersion(result.VersionId) ?? '未启用版本') + ' · SHA-256 ' + f.sha)
    } catch (error) {
      throw new InfraError('已验证 ' + manifests.length + '/' + files.length + '，停止于 ' + f.Key + ' · ' + describeStorageError(error) +
        (manifests.length ? '\n' + manifests.join('\n') : ''))
    } finally { await file.close() }
  }
  return '上传与回读验证通过\n' + manifests.join('\n')
}

export async function deleteVersion(client: S3Client, target: Storage, input: Extract<InfraAction, { action: 'deleteVersion' }>,
  control: InfraControl) {
  const location = { Bucket: target.scope, Key: input.name, VersionId: input.version }
  const head = await client.send(new HeadObjectCommand({ ...location, IfMatch: input.etag }), request())
  ensure(head.VersionId === input.version && head.ETag === input.etag, '版本已变化')
  await control.confirm('永久删除指定版本，无法撤销。如删除当前版本，较早版本可能变为可见。\n对象 ' + input.name +
    '\n版本 ' + input.version + '\nETag ' + input.etag)
  const result = await client.send(new DeleteObjectCommand({ ...location, IfMatch: input.etag }), request())
  ensure(result.VersionId === input.version, '删除响应未确认指定版本，请人工核对')
  try {
    await client.send(new HeadObjectCommand(location), request())
  } catch (error) {
    if ((error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode === 404)
      return '已确认指定版本不可见 · ' + input.version
    throw error
  }
  throw new InfraError('删除后版本仍可见，请人工核对')
}
