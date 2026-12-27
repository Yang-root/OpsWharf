import { randomUUID } from 'node:crypto'
import { lstat, open, stat, statfs, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, dialog, shell } from 'electron'
import type {
  Finding, MaintenanceLeaseRequest, MaintenanceReport, MaintenanceRequest, MaintenanceState
} from '../../shared/maintenance'
import { verifyInWorker } from '../connectors/maintenance.connector'
import { readConnections } from '../models/connection.repository'
import { maintenanceDirectory, readMaintenance, writeMaintenance } from '../models/maintenance.repository'
import { testConnection } from './connection.service'
import { connectivity, readDatabase, readRedis } from './maintenance.database'
import {
  capacityAnalysis, compareConfigs, DAY, finding, inspectCertificates, MaintenanceError, parseDocument,
  requireValid, reviewAccounts, reviewPatches, UUID
} from './maintenance.model'
import {
  assertLeaseAction, checkedSnapshotPath, removeSnapshot, restoreSnapshot, verifySnapshot
} from './maintenance.snapshot'
import { runQuery } from './query.service'
import { readInspectionInfo } from './redis.service'

function snapshotDirectory() {
  return join(maintenanceDirectory(), 'sandboxes')
}

const EXTENSIONS = {
  json: ['json'],
  sqlite: ['sqlite', 'sqlite3', 'db', 'db3', 'bak'],
  pem: ['pem', 'crt', 'cer']
}

async function selectFiles(title: string, type: keyof typeof EXTENSIONS, multiple = false): Promise<string[]> {
  const result = await dialog.showOpenDialog({
    title, properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: [{ name: type.toUpperCase(), extensions: EXTENSIONS[type] }]
  })
  if (result.canceled) return []
  requireValid(result.filePaths.length <= (multiple ? 8 : 1), '一次最多选择 8 份文件')
  return result.filePaths
}

async function readText(path: string): Promise<string> {
  const info = await lstat(path)
  const limit = 256 * 1024
  requireValid(info.isFile() && !info.isSymbolicLink() && info.size <= limit, '仅支持不超过 256 KiB 的常规文件')
  const file = await open(path, 'r')
  try {
    const current = await file.stat()
    requireValid(current.dev === info.dev && current.ino === info.ino && current.size === info.size, '文件已变化，请重新选择')
    const buffer = Buffer.alloc(limit + 1)
    const { bytesRead } = await file.read(buffer)
    requireValid(bytesRead === info.size, '读取不完整，请重新选择文件')
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead))
    } catch {
      throw new MaintenanceError('仅支持 UTF-8 编码')
    }
  } finally {
    await file.close()
  }
}

async function readJson(path: string) {
  return parseDocument(await readText(path))
}

async function examineConnection(
  request: Extract<MaintenanceRequest, { connectionId: string }>,
  report: MaintenanceReport,
  state: MaintenanceState
): Promise<Finding[]> {
  const { connectionId, updatedAt, kind } = request
  async function saved() {
    const item = (await readConnections()).find(c => c.id === connectionId)
    requireValid(item && item.updatedAt === updatedAt, '连接已删除或修改，请刷新连接后重试')
    return item
  }
  const connection = await saved()
  const { type, env, name } = connection
  report.target = `${env} · ${name} · ${type}`
  report.series = `${kind}:${connectionId}:${updatedAt}`
  if (kind === 'connectivity') {
    requireValid(['mysql', 'postgres', 'redis', 'mongodb'].includes(type), '请选择已保存的网络数据库连接')
    const result = await testConnection(connection)
    if (result.latencyMs !== undefined) report.metrics = { latencyMs: result.latencyMs }
    return connectivity(result)
  }
  requireValid(type === 'mysql' || type === 'postgres' || type === 'redis', '请选择 MySQL、PostgreSQL 或 Redis')
  const previous = state.reports.find(r => r.series === report.series && r.metrics && Object.keys(r.metrics).length)
  const result = type === 'redis'
    ? await readRedis(async section => {
      await saved()
      return readInspectionInfo(connectionId, section)
    }, previous)
    : await readDatabase(type, async sql => {
      await saved()
      return runQuery({ connectionId, sql })
    }, previous)
  await saved()
  report.metrics = result.metrics
  return result.findings
}

async function collect(
  request: MaintenanceRequest, report: MaintenanceReport, state: MaintenanceState, check?: () => void
): Promise<Finding[] | null> {
  const { kind } = request
  switch (kind) {
    case 'database':
    case 'connectivity':
      return examineConnection(request, report, state)
    case 'ca': {
      const connections = (await readConnections()).filter(c => c.type === 'mysql' || c.type === 'postgres')
      report.target = `已配置的数据库 CA · ${connections.length} 个连接`
      if (!connections.length) return [finding('unknown', '无适用连接', '未配置 MySQL 或 PostgreSQL 连接')]
      const results = connections.slice(0, 60).flatMap(c => {
        const label = `${c.env} · ${c.name} · ${c.tlsMode || 'disable'}`
        return c.tlsCa ? inspectCertificates(label, c.tlsCa, Date.now())
          : [finding('unknown', label, '无本地 CA，无法判断实际服务端证书有效期')]
      })
      if (connections.length > 60) results.push(finding('unknown', '部分覆盖', '仅检查前 60 个连接'))
      return results
    }
    case 'certificates': {
      const files = await selectFiles('选择公开证书（PEM，最多 8 份）', 'pem', true)
      if (!files.length) return null
      report.target = `本地公开证书 · ${files.length} 份`
      const results: Finding[] = []
      for (const path of files) results.push(...inspectCertificates(basename(path), await readText(path), Date.now()))
      return results
    }
    case 'drift': {
      const [base] = await selectFiles('第 1 步 · 选择 JSON 基线', 'json')
      if (!base) return null
      const instances = await selectFiles('第 2 步 · 选择待比较的实例配置（最多 8 份）', 'json', true)
      if (!instances.length) return null
      requireValid(!instances.includes(base), '基线不可用作待比较实例')
      report.target = `基线 ${basename(base)} · ${instances.length} 个实例`
      const values = await Promise.all(instances.map(async (path, index) => ({
        name: `#${index + 1} ${basename(path)}`, value: await readJson(path)
      })))
      return compareConfigs(await readJson(base), values, request.exceptions)
    }
    case 'accounts':
    case 'patches': {
      const [file] = await selectFiles(kind === 'accounts' ? '选择脱敏账号清单' : '选择已核实的版本及公告清单', 'json')
      if (!file) return null
      report.target = basename(file)
      const value = await readJson(file)
      return kind === 'accounts' ? reviewAccounts(value, Date.now()) : [
        finding('info', '本地匹配', '根据提供的公告逐项匹配版本，未联网验证来源。须先在测试批次验证兼容性，再单独批准下一批次'),
        ...reviewPatches(value, Date.now())
      ]
    }
    case 'capacity': {
      report.target = '工作台数据所在磁盘'
      const path = app.getPath('userData')
      const volume = await statfs(path)
      const time = Date.now()
      const total = volume.blocks * volume.bsize
      const free = volume.bavail * volume.bsize
      report.series = 'disk:' + (await stat(path)).dev
      report.metrics = { total, free, time }
      const previous = state.reports.find(r => r.series === report.series && r.metrics?.total === total &&
        time - r.metrics.time >= DAY / 24)
      const p = previous?.metrics
      return capacityAnalysis({ total, free, time }, p && { total: p.total, free: p.free, time: p.time })
    }
    case 'restore':
    case 'provision':
    case 'failover': {
      if (kind === 'provision') requireValid(state.leases.length < 8, '最多保留 8 个隔离测试库，请回收已到期的副本')
      const [primary] = kind === 'failover' ? await selectFiles('第 1 步 · 选择独立主快照', 'sqlite') : []
      if (kind === 'failover' && !primary) return null
      const [source] = await selectFiles(kind === 'failover' ? '第 2 步 · 选择独立备用快照' : '选择独立 SQLite 快照', 'sqlite')
      if (!source) return null
      requireValid(source !== primary, '主备不能是同一份文件')
      report.target = basename(source)
      check?.()
      const result = await restoreSnapshot(snapshotDirectory(), source, verifyInWorker, {
        primary, days: kind === 'provision' ? request.days : undefined
      })
      if (result.lease) state.leases.unshift(result.lease)
      return result.findings
    }
  }
}

function reportFor(kind: MaintenanceReport['kind'], target: string): MaintenanceReport {
  return { id: randomUUID(), kind, target, startedAt: new Date().toISOString(), durationMs: 0, findings: [] }
}

function failure(error: unknown): Finding {
  return finding('failed', '检查中止', error instanceof MaintenanceError ? error.message :
    '读取或验证失败，请检查文件权限、磁盘空间与数据格式')
}

let busy = false
export async function withMaintenance<T>(work: () => Promise<T>): Promise<T> {
  if (busy) throw new MaintenanceError('专项运维正在执行，请稍后再试')
  busy = true
  try { return await work() }
  finally { busy = false }
}

export async function runMaintenance(request: MaintenanceRequest, check?: () => void): Promise<MaintenanceReport | null> {
  const state = await readMaintenance()
  const count = state.leases.length
  const report = reportFor(request.kind, '本地检查')
  try {
    check?.()
    const findings = await collect(request, report, state, check)
    if (findings === null) return null
    report.findings = findings
  } catch (error) {
    report.findings = [failure(error)]
  }
  report.durationMs = Date.now() - Date.parse(report.startedAt)
  state.reports.unshift(report)
  try {
    await writeMaintenance(state)
  } catch {
    if (state.leases.length > count) {
      await removeSnapshot(snapshotDirectory(), state.leases[0]).catch(() => {
        throw new MaintenanceError(`保存与清理失败，请手动核查隔离库 ${state.leases[0].id}`)
      })
    }
    throw new MaintenanceError('专项运维历史保存失败，请检查磁盘空间')
  }
  return report
}

export async function updateLease(request: MaintenanceLeaseRequest, check?: () => void): Promise<MaintenanceState> {
  const state = await readMaintenance()
  const lease = state.leases.find(item => item.id === request.id)
  const now = Date.now()
  check?.()
  assertLeaseAction(lease, request, now)
  const directory = snapshotDirectory()
  const target = `${lease.name} · ${lease.id.slice(0, 8)}`
  const report = reportFor('verify', target)
  switch (request.action) {
    case 'verify':
      try {
        report.findings = await verifySnapshot(directory, lease, verifyInWorker)
      } catch (error) {
        report.findings = [failure(error)]
      }
      break
    case 'reveal':
      shell.showItemInFolder(await checkedSnapshotPath(directory, lease))
      return state
    case 'protect':
    case 'unprotect':
      lease.protected = request.action === 'protect'
      report.findings = [finding('info', '回收保护', lease.protected ? '已启用' : '已停用')]
      break
    case 'renew':
      lease.expiresAt = new Date(Math.max(now, Date.parse(lease.expiresAt)) + 7 * DAY).toISOString()
      report.findings = [finding('info', '续期 7 天', '新到期时间 ' + lease.expiresAt)]
      break
    case 'reclaim': {
      const confirm = await dialog.showMessageBox({
        type: 'warning', buttons: ['取消', '回收副本'], cancelId: 0, defaultId: 0,
        message: '确认删除已到期的本地隔离副本？', detail: target + '。删除后无法撤销，原始快照不受影响。'
      })
      if (confirm.response !== 1) return state
      const current = (await readMaintenance()).leases.find(item => item.id === request.id)
      assertLeaseAction(current, request, Date.now())
      requireValid(current.sha256 === lease.sha256, '副本已变化，禁止回收')
      check?.()
      await removeSnapshot(directory, current)
      state.leases = state.leases.filter(item => item.id !== request.id)
      report.findings = [finding('info', '到期回收', '本地隔离副本已删除')]
      break
    }
  }
  lease.revision += 1
  report.durationMs = Date.now() - now
  state.reports.unshift(report)
  state.reports = state.reports.slice(0, 60)
  await writeMaintenance(state)
  return state
}

export async function exportMaintenance(id: unknown): Promise<boolean> {
  requireValid(typeof id === 'string' && UUID.test(id), '记录 ID 无效')
  const report = (await readMaintenance()).reports.find(item => item.id === id)
  requireValid(report, '历史记录已过期')
  const file = await dialog.showSaveDialog({
    title: '导出专项运维证据（请选择新文件）',
    defaultPath: `maintenance-${report.kind}-${id.slice(0, 8)}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (file.canceled || !file.filePath) return false
  await writeFile(file.filePath, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 }).catch(() => {
    throw new MaintenanceError('导出失败，请选择新文件并检查写入权限')
  })
  return true
}
