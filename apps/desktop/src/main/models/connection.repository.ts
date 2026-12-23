import { join } from 'node:path'
import { app } from 'electron'
import type { ConnectionType, Environment, TlsMode } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'
import { withConfigLock } from './config-lock'

export interface StoredConnection {
  id: string
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  database: string
  /** SQLite 数据库文件绝对路径；其他类型为空 */
  filePath?: string
  /** MongoDB 连接串（不含密码）；其他类型为空 */
  mongoUri?: string
  env: Environment
  /** 自定义分组；为空时按 env 归组 */
  group?: string
  readonly: boolean
  /** MySQL / PostgreSQL 的 TLS 模式；缺省按 disable 处理（兼容旧数据） */
  tlsMode?: TlsMode
  /** CA 证书 PEM 文本；公共材料，可随连接导出 */
  tlsCa?: string
  /** SSH 主机公钥指纹 `SHA256:...`；空表示尚未固定 */
  hostKeyFingerprint?: string
  credentialRotatedAt?: string
  createdAt: string
  updatedAt: string
}

interface StoreFile {
  version: number
  connections: StoredConnection[]
}

function storePath(): string {
  return join(app.getPath('userData'), 'connections.json')
}

export async function readConnections(): Promise<StoredConnection[]> {
  const file = await readJsonFile<StoreFile>(storePath(), { version: 1, connections: [] })
  if (!Array.isArray(file?.connections)) throw new Error('连接配置损坏，请恢复备份')
  return file.connections
}

async function replaceConnections(items: StoredConnection[]): Promise<void> {
  await writeJsonFile(storePath(), { version: 1, connections: items })
}

export function writeConnections(items: StoredConnection[]): Promise<void> {
  return withConfigLock('connections', () => replaceConnections(items))
}

export function withConnections<T>(
  operation: (items: StoredConnection[], replace: typeof replaceConnections) => Promise<T>
): Promise<T> {
  return withConfigLock('connections', async () => operation(await readConnections(), replaceConnections))
}

export function nextRevision(previous: string): string {
  return new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString()
}

/**
 * 首次连接后固定主机指纹。已有指纹时永不覆盖：
 * 覆盖等于取消锁定，会让中间人攻击在第二次连接时"自动通过"。
 * 返回是否真的写入。
 */
export function rememberHostKey(connectionId: string, fingerprint: string, revision: string): Promise<boolean> {
  return withConnections(async (items, replace) => {
    const item = items.find((entry) => entry.id === connectionId)
    if (!item || item.type !== 'ssh' || item.hostKeyFingerprint || item.updatedAt !== revision) return false
    item.hostKeyFingerprint = fingerprint
    item.updatedAt = nextRevision(item.updatedAt)
    await replace(items)
    return true
  })
}
