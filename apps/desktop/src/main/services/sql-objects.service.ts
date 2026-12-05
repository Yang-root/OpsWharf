import type {
  SqlObjectColumn,
  SqlObjectColumnsInput,
  SqlObjectConnectionInput,
  SqlObjectNamespace,
  SqlObjectTable,
  SqlObjectTablesInput
} from '../../shared/api'
import type { SslOptions } from '../connectors/tls-options'
import { sslOptionsFor } from '../connectors/tls-options'
import {
  listMysqlColumns,
  listMysqlNamespaces,
  listMysqlTables,
  toFriendlyMessage as toMysqlFriendlyMessage
} from '../connectors/mysql.connector'
import {
  listPostgresColumns,
  listPostgresNamespaces,
  listPostgresTables,
  toFriendlyMessage as toPostgresFriendlyMessage
} from '../connectors/postgres.connector'
import {
  listSqliteColumns,
  listSqliteNamespaces,
  listSqliteTables,
  type SqliteTarget
} from '../connectors/sqlite.connector'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { getSecret } from '../models/secret.store'

interface SqlObjectTarget {
  host: string
  port: number
  username: string
  password: string
  database: string
  /** TLS 选项；缺省不加密 */
  ssl?: SslOptions
}

type SqlConnection = StoredConnection & { type: 'mysql' | 'postgres' | 'sqlite' }
type SqlObjectType = SqlConnection['type']

async function findSqlConnection(connectionId: string): Promise<SqlConnection> {
  const items = await readConnections()
  const connection = items.find((item) => item.id === connectionId)
  if (!connection) throw new Error('连接不存在')
  if (connection.type !== 'mysql' && connection.type !== 'postgres' && connection.type !== 'sqlite') {
    throw new Error('对象浏览仅支持 MySQL / PostgreSQL / SQLite 连接')
  }
  return connection as SqlConnection
}

function sqliteTarget(connection: SqlConnection): SqliteTarget {
  if (!connection.filePath) throw new Error('该连接未配置 SQLite 数据库文件')
  return { filePath: connection.filePath }
}

async function resolveTarget(connection: StoredConnection): Promise<SqlObjectTarget> {
  const password = await getSecret(connection.id)
  if (!password) throw new Error('该连接未保存密码，请编辑连接后重新输入')
  return {
    host: connection.host,
    port: connection.port,
    username: connection.username,
    password,
    database: connection.database,
    ssl: sslOptionsFor(connection)
  }
}

function fail(connectionType: SqlObjectType, error: unknown): never {
  // SQLite 连接器抛出的已是中文错误，直接透传
  if (connectionType === 'sqlite') {
    throw error instanceof Error ? error : new Error(String(error))
  }
  const message =
    connectionType === 'mysql' ? toMysqlFriendlyMessage(error) : toPostgresFriendlyMessage(error)
  throw new Error(message)
}

function requireText(value: string, label: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new Error(`${label}不能为空`)
  return text
}

export async function listSqlObjectNamespaces(
  input: SqlObjectConnectionInput
): Promise<SqlObjectNamespace[]> {
  const connection = await findSqlConnection(input.connectionId)
  if (connection.type === 'sqlite') return listSqliteNamespaces()

  const target = await resolveTarget(connection)

  try {
    if (connection.type === 'mysql') {
      const names = await listMysqlNamespaces(target)
      return names.map((name) => ({
        name,
        kind: 'database' as const,
        isCurrent: Boolean(connection.database) && name === connection.database
      }))
    }

    const names = await listPostgresNamespaces(target)
    return names.map((name) => ({
      name,
      kind: 'schema' as const,
      isCurrent: name === 'public'
    }))
  } catch (error) {
    return fail(connection.type, error)
  }
}

export async function listSqlObjectTables(input: SqlObjectTablesInput): Promise<SqlObjectTable[]> {
  const namespace = requireText(input.namespace, '命名空间')
  const connection = await findSqlConnection(input.connectionId)

  try {
    if (connection.type === 'sqlite') {
      return await listSqliteTables(sqliteTarget(connection))
    }

    const target = await resolveTarget(connection)
    return connection.type === 'mysql'
      ? await listMysqlTables(target, namespace)
      : await listPostgresTables(target, namespace)
  } catch (error) {
    return fail(connection.type, error)
  }
}

export async function listSqlObjectColumns(
  input: SqlObjectColumnsInput
): Promise<SqlObjectColumn[]> {
  const namespace = requireText(input.namespace, '命名空间')
  const table = requireText(input.table, '表名')
  const connection = await findSqlConnection(input.connectionId)

  try {
    if (connection.type === 'sqlite') {
      return await listSqliteColumns(sqliteTarget(connection), table)
    }

    const target = await resolveTarget(connection)
    return connection.type === 'mysql'
      ? await listMysqlColumns(target, namespace, table)
      : await listPostgresColumns(target, namespace, table)
  } catch (error) {
    return fail(connection.type, error)
  }
}
