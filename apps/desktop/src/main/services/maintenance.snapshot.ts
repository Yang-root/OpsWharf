import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Finding, MaintenanceLease, MaintenanceLeaseRequest } from '../../shared/maintenance'
import type { SnapshotSummary } from '../connectors/maintenance.sqlite'
import { DAY, finding, MaintenanceError, requireValid, UUID } from './maintenance.model'

const MAX_SNAPSHOT = 256 * 1024 * 1024
type Verifier = (path: string) => Promise<SnapshotSummary | null>

async function assertStandalone(path: string): Promise<void> {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const exists = await lstat(path + suffix).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return false
    })
    requireValid(!exists, '检测到 SQLite 活动文件，请使用关闭连接后导出的独立快照')
  }
}

async function inspectFile(path: string) {
  // Windows 文件编号可能超过安全整数范围，保留原始编号比较硬链接。
  const info = await lstat(path, { bigint: true })
  requireValid(info.isFile() && !info.isSymbolicLink() && info.size >= 100 && info.size <= MAX_SNAPSHOT,
    '需要 100 字节～256 MiB 的常规 SQLite 文件，拒绝链接')
  await assertStandalone(path)
  return { dev:info.dev, ino:info.ino, size:Number(info.size), mtime:info.mtime,
    mtimeNs:info.mtimeNs, ctimeNs:info.ctimeNs }
}

async function fingerprint(path: string, destination?: Awaited<ReturnType<typeof open>>) {
  const before = await inspectFile(path)
  const input = await open(path, 'r')
  try {
    const stat = await input.stat({ bigint: true })
    requireValid(stat.dev === before.dev && stat.ino === before.ino && stat.isFile(), '快照在打开前发生变化')
    const digest = createHash('sha256')
    const buf = Buffer.alloc(1024 * 1024)
    let total = 0
    while (total < before.size) {
      const { bytesRead } = await input.read(buf, 0, Math.min(buf.length, before.size - total), total)
      requireValid(bytesRead > 0, '读取不完整，请重新导出快照')
      if (total === 0) {
        requireValid(bytesRead >= 100 && buf.toString('latin1', 0, 16) === 'SQLite format 3\u0000', '无效的 SQLite 文件头')
        requireValid(buf[18] === 1 && buf[19] === 1, '仅支持独立的非 WAL 快照，请使用 VACUUM INTO 等方式另行导出')
      }
      const chunk = buf.subarray(0, bytesRead)
      digest.update(chunk)
      if (destination) await destination.writeFile(chunk)
      total += bytesRead
    }
    const after = await inspectFile(path)
    requireValid(after.dev === before.dev && after.ino === before.ino && after.size === before.size &&
      after.mtimeNs === before.mtimeNs && after.ctimeNs === before.ctimeNs, '读取期间快照发生变化，请停止写入后重试')
    return { digest: digest.digest('hex'), size: before.size, modified: before.mtime.toISOString(), dev: before.dev, ino: before.ino }
  } finally {
    await input.close()
  }
}

async function managedFile(directory: string, id: string): Promise<string> {
  requireValid(UUID.test(id), '隔离库标识无效')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const stat = await lstat(directory)
  requireValid(stat.isDirectory() && !stat.isSymbolicLink(), '隔离目录无效')
  return join(directory, id + '.sqlite')
}

function verification(summary: SnapshotSummary | null): Finding {
  if (!summary) return finding('failed', '结构与完整性', '数据库不可读、完整性检查失败或检查超过 20 秒')
  if (summary.foreignKeyViolation) return finding('failed', '外键一致性', '存在未满足的外键约束，请核对恢复点与依赖')
  const detail = `完整性与外键检查通过 · ${summary.tables} 张表 · ${summary.views} 个视图 · ${summary.indexes} 个索引 · user_version ${summary.userVersion}`
  return summary.tables ? finding('pass', '副本可读', detail) : finding('review', '未发现用户表', detail)
}

export interface SnapshotRun {
  findings: Finding[]
  lease?: MaintenanceLease
}

export async function restoreSnapshot(
  directory: string,
  source: string,
  verify: Verifier,
  options: { days?: number; primary?: string } = {}
): Promise<SnapshotRun> {
  const id = randomUUID()
  const path = await managedFile(directory, id)
  const findings: Finding[] = []
  const output = await open(path, 'wx', 0o600)
  let retained = false
  try {
    const image = await fingerprint(source, output).finally(() => output.close())
    findings.push(finding('info', '快照', `${image.size} 字节 · 修改时间 ${image.modified} · 非业务数据时间点 · SHA-256 ${image.digest}`))
    const replica = await fingerprint(path)
    requireValid(image.digest === replica.digest, '副本摘要不一致，已中止')
    findings.push(finding('pass', '恢复校验', '隔离副本 SHA-256 与所选快照一致'))
    if (options.primary) {
      const primary = await fingerprint(options.primary)
      requireValid(primary.dev !== image.dev || primary.ino !== image.ino, '主备必须是两个独立文件')
      findings.push(finding('info', '主快照', `${basename(options.primary)} · 修改时间 ${primary.modified} · SHA-256 ${primary.digest}`))
      if (primary.digest !== replica.digest) {
        findings.push(finding('review', '演练已停止', '主备字节摘要不同，需核实同步点和业务一致性，未切换读路径'))
        return { findings }
      }
      findings.push(finding('pass', '隔离切换前置检查', '主备字节摘要一致，切换到隔离副本执行只读校验'))
    }
    const started = Date.now()
    const result = verification(await verify(path))
    findings.push(result)
    if (result.state !== 'pass') return { findings }
    if (options.primary) {
      findings.push(finding('info', '模拟切换', `隔离读路径建立与校验耗时 ${Date.now() - started} ms，未更改真实入口。仍需演练应用依赖与业务读写`))
    }
    if (options.days) {
      const now = Date.now()
      const lease: MaintenanceLease = {
        id, name: basename(source), revision: 1, createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + options.days * DAY).toISOString(), protected: false, sha256: image.digest
      }
      findings.push(finding('pass', '隔离库已就绪', `编号 ${id} · 到期 ${lease.expiresAt} · 仅在手动确认后回收`))
      retained = true
      return { findings, lease }
    }
    return { findings }
  } finally {
    if (!retained) {
      await unlink(path).catch(() => { throw new MaintenanceError(`临时副本清理失败，请手动检查隔离目录中的 ${id}.sqlite`) })
      findings.push(finding('info', '清理', '已删除本次临时副本，源文件保持原样'))
    }
  }
}

export function assertLeaseAction(lease: MaintenanceLease | undefined, request: MaintenanceLeaseRequest, now: number): asserts lease is MaintenanceLease {
  requireValid(lease && lease.id === request.id && lease.revision === request.revision, '隔离库状态已更新，请刷新后操作')
  requireValid(UUID.test(lease.id) && typeof lease.protected === 'boolean' && Number.isFinite(Date.parse(lease.expiresAt)),
    '隔离库信息损坏，已停止操作')
  if (request.action === 'reclaim') {
    requireValid(!lease.protected && Date.parse(lease.expiresAt) <= now, '受保护或尚未到期的隔离库禁止回收')
  }
}

export async function checkedSnapshotPath(directory: string, lease: MaintenanceLease): Promise<string> {
  const path = await managedFile(directory, lease.id)
  requireValid((await fingerprint(path)).digest === lease.sha256, '隔离库内容已变化，拒绝操作。请人工核对改动')
  return path
}

export async function removeSnapshot(directory: string, lease: MaintenanceLease): Promise<void> {
  await unlink(await checkedSnapshotPath(directory, lease))
}

export async function verifySnapshot(directory: string, lease: MaintenanceLease, verify: Verifier): Promise<Finding[]> {
  const path = await checkedSnapshotPath(directory, lease)
  return [finding('pass', '摘要一致', `SHA-256 ${lease.sha256}`), verification(await verify(path))]
}
