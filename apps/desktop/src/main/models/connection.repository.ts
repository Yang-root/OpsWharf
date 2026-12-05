import { join } from 'node:path'
import { app } from 'electron'
import type { ConnectionType, Environment } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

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
  return Array.isArray(file.connections) ? file.connections : []
}

export async function writeConnections(items: StoredConnection[]): Promise<void> {
  await writeJsonFile(storePath(), { version: 1, connections: items })
}
