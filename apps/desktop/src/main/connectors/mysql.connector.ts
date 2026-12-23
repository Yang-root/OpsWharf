import { createConnection } from 'mysql2/promise'
import { isIP } from 'node:net'
import { checkServerIdentity, type PeerCertificate } from 'node:tls'
import type { SslOptions } from './tls-options'
import type { QueryCell, QueryResult, SqlObjectColumn, SqlObjectTable } from '../../shared/api'

export interface MysqlTarget {
  host: string
  port: number
  username: string
  password: string
  database: string
  /** TLS 选项；缺省不加密，见 connectors/tls-options.ts */
  ssl?: SslOptions
}

const CONNECT_TIMEOUT = 10_000
const QUERY_TIMEOUT = 15_000
export const ROW_LIMIT = 500

/**
 * mysql2 仅对域名做主机名校验（IP 会被当成无 servername 直接跳过）。
 * verify-full 连 IP 时用 Node 的 checkServerIdentity 补一次，确保证书包含该 IP。
 */
function assertIpIdentity(connection: unknown, host: string, ssl?: SslOptions): void {
  if (!ssl?.verifyIdentity || isIP(host) === 0) return
  const core = connection as {
    connection?: { stream?: { getPeerCertificate?: (detailed?: boolean) => PeerCertificate } }
  }
  const cert = core.connection?.stream?.getPeerCertificate?.(true)
  if (!cert || Object.keys(cert).length === 0) {
    throw new Error('无法读取服务端证书，verify-full 已拒绝连接')
  }
  const error = checkServerIdentity(host, cert)
  if (error) throw error
}

async function createClient(target: MysqlTarget) {
  const connection = await createConnection({
    host: target.host,
    port: target.port,
    user: target.username,
    password: target.password,
    database: target.database || undefined,
    connectTimeout: CONNECT_TIMEOUT,
    multipleStatements: false,
    ...(target.ssl ? { ssl: target.ssl } : {})
  })

  try {
    assertIpIdentity(connection, target.host, target.ssl)
  } catch (error) {
    await connection.end().catch(() => {})
    throw error
  }

  return connection
}

export async function testMysqlConnection(target: MysqlTarget): Promise<void> {
  const connection = await createClient(target)
  try {
    await connection.query('SELECT 1')
  } finally {
    await connection.end()
  }
}

/** 归一化驱动返回值，保证 IPC 可序列化。 */
function normalizeValue(value: unknown): QueryCell {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex')}`
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value
  return JSON.stringify(value)
}

export async function runMysqlQuery(target: MysqlTarget, sql: string, limit = ROW_LIMIT): Promise<QueryResult> {
  const started = Date.now()
  const connection = await createClient(target)

  try {
    const [rows, fields] = await connection.query({ sql, rowsAsArray: true, timeout: QUERY_TIMEOUT })
    const columns = (fields ?? []).map((field) => field.name)
    const all = (rows as unknown[][]).map((row) => row.map(normalizeValue))

    return {
      columns,
      rows: all.slice(0, limit),
      rowCount: all.length,
      durationMs: Date.now() - started,
      truncated: all.length > limit
    }
  } finally {
    await connection.end()
  }
}

export interface MysqlWriteResult {
  affectedRows: number
  durationMs: number
}

export interface RawExplainResult {
  raw: string
  durationMs: number
}

/**
 * 只读 EXPLAIN：语句已由优化守卫校验为单条 SELECT。
 * 只返回原始 JSON 计划，不执行原 SQL。
 */
export async function explainMysqlQuery(
  target: MysqlTarget,
  sql: string
): Promise<RawExplainResult> {
  const started = Date.now()
  const connection = await createClient(target)

  try {
    const [rows] = await connection.query({
      sql: `EXPLAIN FORMAT=JSON ${sql}`,
      timeout: QUERY_TIMEOUT
    })
    const list = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : []
    const first = list[0]
    const raw = first
      ? String(
          Object.values(first).find((value) => typeof value === 'string' && value.trim() !== '') ??
            ''
        )
      : ''
    if (!raw) throw new Error('MySQL EXPLAIN 未返回执行计划')
    return { raw, durationMs: Date.now() - started }
  } finally {
    await connection.end()
  }
}

/**
 * 执行单条 DML。语句已由写守卫校验，这里只负责执行与行数归一化。
 * 调用方负责只读连接与二次确认校验。
 */
export async function runMysqlWrite(target: MysqlTarget, statement: string): Promise<MysqlWriteResult> {
  const started = Date.now()
  const connection = await createClient(target)

  try {
    const [result] = await connection.query({ sql: statement, timeout: QUERY_TIMEOUT })
    const affectedRows = Array.isArray(result)
      ? result.length
      : Number((result as { affectedRows?: number }).affectedRows ?? 0)
    return { affectedRows, durationMs: Date.now() - started }
  } finally {
    await connection.end()
  }
}

/**
 * 用 EXPLAIN 汇总预估扫描行数。EXPLAIN 失败时返回 null，由界面标注「无法预估」。
 * INSERT 固定按 1 行返回。
 */
export async function estimateMysqlWriteImpact(
  target: MysqlTarget,
  statement: string,
  kind: 'insert' | 'update' | 'delete'
): Promise<number | null> {
  if (kind === 'insert') return 1

  const connection = await createClient(target)
  try {
    const [rows] = await connection.query({ sql: `EXPLAIN ${statement}`, timeout: QUERY_TIMEOUT })
    if (!Array.isArray(rows)) return null

    let total = 0
    for (const row of rows as Record<string, unknown>[]) {
      const value = Number(row.rows)
      if (Number.isFinite(value) && value > 0) total += value
    }
    return total
  } catch {
    return null
  } finally {
    await connection.end()
  }
}

/** 对象浏览器：列出可访问数据库。 */
export async function listMysqlNamespaces(target: MysqlTarget): Promise<string[]> {
  const connection = await createClient(target)
  try {
    const [rows] = await connection.query({ sql: 'SHOW DATABASES', timeout: QUERY_TIMEOUT })
    return (rows as unknown as Array<Record<string, unknown>>)
      .map((row) => String(row.Database ?? ''))
      .filter(Boolean)
      .sort((left, right) => left.localeCompare(right, 'zh-CN'))
      .slice(0, 500)
  } finally {
    await connection.end()
  }
}

export async function listMysqlTables(
  target: MysqlTarget,
  namespace: string
): Promise<SqlObjectTable[]> {
  const connection = await createClient(target)
  try {
    const [rows] = await connection.execute(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS tableType, TABLE_COMMENT AS tableComment
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_NAME
       LIMIT 1000`,
      [namespace]
    )
    return (rows as unknown as Array<Record<string, unknown>>).map((row) => ({
      name: String(row.name ?? ''),
      type: /view/i.test(String(row.tableType ?? '')) ? 'view' : 'table',
      comment: String(row.tableComment ?? '').trim() || undefined
    }))
  } finally {
    await connection.end()
  }
}

export async function listMysqlColumns(
  target: MysqlTarget,
  namespace: string,
  table: string
): Promise<SqlObjectColumn[]> {
  const connection = await createClient(target)
  try {
    const [rows] = await connection.execute(
      `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS columnType, IS_NULLABLE AS nullable,
              COLUMN_KEY AS columnKey, COLUMN_COMMENT AS columnComment,
              (SELECT MIN(CONCAT(k.REFERENCED_TABLE_NAME, '.', k.REFERENCED_COLUMN_NAME))
               FROM information_schema.KEY_COLUMN_USAGE k
               WHERE k.TABLE_SCHEMA = c.TABLE_SCHEMA AND k.TABLE_NAME = c.TABLE_NAME
                 AND k.COLUMN_NAME = c.COLUMN_NAME AND k.REFERENCED_TABLE_SCHEMA = c.TABLE_SCHEMA
                 AND NOT EXISTS (
                   SELECT 1 FROM information_schema.KEY_COLUMN_USAGE other_key
                   WHERE other_key.TABLE_SCHEMA = k.TABLE_SCHEMA AND other_key.TABLE_NAME = k.TABLE_NAME
                     AND other_key.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND other_key.COLUMN_NAME <> k.COLUMN_NAME
                 )
               HAVING COUNT(*) = 1) AS referenceName
       FROM information_schema.COLUMNS c
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION
       LIMIT 500`,
      [namespace, table]
    )
    return (rows as unknown as Array<Record<string, unknown>>).map((row) => ({
      name: String(row.name ?? ''),
      type: String(row.columnType ?? ''),
      nullable: String(row.nullable ?? '').toUpperCase() === 'YES',
      ...(typeof row.referenceName === 'string' && /^\w+\.\w+$/.test(row.referenceName)
        ? { references: { table: row.referenceName.split('.')[0], column: row.referenceName.split('.')[1] } } : {}),
      primaryKey: String(row.columnKey ?? '').toUpperCase() === 'PRI',
      comment: String(row.columnComment ?? '').trim() || undefined
    }))
  } finally {
    await connection.end()
  }
}

/** 把驱动错误转成可读中文，避免原始堆栈直接暴露给界面。 */export function toFriendlyMessage(error: unknown): string {
  const code = (error as { code?: string }).code
  switch (code) {
    case 'ER_ACCESS_DENIED_ERROR':
      return '用户名或密码错误'
    case 'ER_BAD_DB_ERROR':
      return '数据库不存在'
    case 'ER_NO_DB_ERROR':
      return '未选择数据库：请编辑连接填写数据库名，或在 SQL 中使用「库名.表名」'
    case 'ECONNREFUSED':
      return '目标端口拒绝连接'
    case 'ETIMEDOUT':
      return '连接超时'
    case 'ENOTFOUND':
      return '主机名无法解析'
    case 'EHOSTUNREACH':
      return '主机不可达'
    default: {
      const sqlMessage = (error as { sqlMessage?: string }).sqlMessage
      if (sqlMessage) return sqlMessage
      return error instanceof Error ? error.message : '连接失败'
    }
  }
}
