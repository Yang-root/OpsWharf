import { Client } from 'pg'
import type { QueryCell, QueryResult, SqlObjectColumn, SqlObjectTable } from '../../shared/api'
import type { SslOptions } from './tls-options'

export interface PostgresTarget {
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

async function createClient(target: PostgresTarget): Promise<Client> {
  const client = new Client({
    host: target.host,
    port: target.port,
    user: target.username,
    password: target.password,
    database: target.database || undefined,
    connectionTimeoutMillis: CONNECT_TIMEOUT,
    query_timeout: QUERY_TIMEOUT,
    statement_timeout: QUERY_TIMEOUT,
    application_name: 'ops-agent-desktop',
    ...(target.ssl ? { ssl: target.ssl } : {})
  })
  await client.connect()
  return client
}

export async function testPostgresConnection(target: PostgresTarget): Promise<void> {
  const client = await createClient(target)
  try {
    await client.query('SELECT 1')
  } finally {
    await client.end()
  }
}

/** 归一化驱动返回值，保证 IPC 可序列化。 */
export function normalizeValue(value: unknown): QueryCell {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex')}`
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value
  return JSON.stringify(value)
}

/**
 * 只读查询：语句已由守卫校验为单条只读语句。
 * 会话级再设置 default_transaction_read_only 作为第二道防线，防止守卫被绕过。
 */
export async function runPostgresQuery(
  target: PostgresTarget,
  sql: string,
  limit = ROW_LIMIT
): Promise<QueryResult> {
  const started = Date.now()
  const client = await createClient(target)

  try {
    await client.query('SET default_transaction_read_only = on')
    await client.query(`SET statement_timeout = ${QUERY_TIMEOUT}`)

    const result = await client.query({ text: sql, rowMode: 'array' })
    const columns = result.fields.map((field) => field.name)
    const all = (result.rows as unknown[][]).map((row) => row.map(normalizeValue))

    return {
      columns,
      rows: all.slice(0, limit),
      rowCount: all.length,
      durationMs: Date.now() - started,
      truncated: all.length > limit
    }
  } finally {
    await client.end()
  }
}

export interface PostgresWriteResult {
  affectedRows: number
  durationMs: number
}

/** 执行单条 DML；语句已由守卫校验，只读与审批由调用方先行判断。 */
export async function runPostgresWrite(
  target: PostgresTarget,
  statement: string
): Promise<PostgresWriteResult> {
  const started = Date.now()
  const client = await createClient(target)

  try {
    await client.query(`SET statement_timeout = ${QUERY_TIMEOUT}`)
    const result = await client.query(statement)
    return {
      affectedRows: typeof result.rowCount === 'number' ? result.rowCount : 0,
      durationMs: Date.now() - started
    }
  } finally {
    await client.end()
  }
}

/** 从 EXPLAIN (FORMAT JSON) 结果中取根节点预估影响行数。 */
export function parsePostgresPlanRows(plan: unknown): number | null {
  let parsed = plan
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return null
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null
  const root = parsed[0] as { Plan?: { 'Plan Rows'?: unknown } } | null
  const rows = root?.Plan?.['Plan Rows']
  return typeof rows === 'number' && Number.isFinite(rows)
    ? Math.max(0, Math.round(rows))
    : null
}

/**
 * 用 EXPLAIN 预估影响行数，不执行语句。只读会话作为第二道防线。
 * 失败时返回 null，由界面标注「无法预估」。
 */
export async function estimatePostgresWriteImpact(
  target: PostgresTarget,
  statement: string
): Promise<number | null> {
  const client = await createClient(target)
  try {
    await client.query('SET default_transaction_read_only = on')
    await client.query(`SET statement_timeout = ${QUERY_TIMEOUT}`)
    const result = await client.query(`EXPLAIN (FORMAT JSON) ${statement}`)
    const plan = (result.rows[0] as Record<string, unknown> | undefined)?.['QUERY PLAN']
    return parsePostgresPlanRows(plan)
  } catch {
    return null
  } finally {
    await client.end()
  }
}

export interface RawExplainResult {
  raw: string
  durationMs: number
}

/**
 * 只读 EXPLAIN：语句已由优化守卫校验为单条 SELECT。
 * 不使用 ANALYZE，避免真正执行查询；会话只读作为第二道防线。
 */
export async function explainPostgresQuery(
  target: PostgresTarget,
  sql: string
): Promise<RawExplainResult> {
  const started = Date.now()
  const client = await createClient(target)

  try {
    await client.query('SET default_transaction_read_only = on')
    await client.query(`SET statement_timeout = ${QUERY_TIMEOUT}`)

    const result = await client.query(
      `EXPLAIN (FORMAT JSON, VERBOSE FALSE, COSTS TRUE) ${sql}`
    )
    const plan = (result.rows[0] as Record<string, unknown> | undefined)?.['QUERY PLAN']
    const raw = typeof plan === 'string' ? plan : JSON.stringify(plan ?? null)
    if (!raw || raw === 'null') throw new Error('PostgreSQL EXPLAIN 未返回执行计划')
    return { raw, durationMs: Date.now() - started }
  } finally {
    await client.end()
  }
}

/** 元数据查询统一走只读会话。 */
async function withMetadataClient<T>(
  target: PostgresTarget,
  run: (client: Client) => Promise<T>
): Promise<T> {
  const client = await createClient(target)
  try {
    await client.query('SET default_transaction_read_only = on')
    await client.query(`SET statement_timeout = ${QUERY_TIMEOUT}`)
    return await run(client)
  } finally {
    await client.end()
  }
}

export async function listPostgresNamespaces(target: PostgresTarget): Promise<string[]> {
  return withMetadataClient(target, async (client) => {
    const result = await client.query(
      `SELECT schema_name AS name
       FROM information_schema.schemata
       WHERE schema_name <> 'information_schema'
         AND schema_name NOT LIKE 'pg\\_%'
       ORDER BY schema_name
       LIMIT 500`
    )
    return (result.rows as Array<Record<string, unknown>>)
      .map((row) => String(row.name ?? ''))
      .filter(Boolean)
  })
}

export async function listPostgresTables(
  target: PostgresTarget,
  schema: string
): Promise<SqlObjectTable[]> {
  return withMetadataClient(target, async (client) => {
    const result = await client.query(
      `SELECT table_name AS name, table_type AS table_type,
              obj_description((quote_ident(table_schema) || '.' || quote_ident(table_name))::regclass) AS comment
       FROM information_schema.tables
       WHERE table_schema = $1 AND table_type IN ('BASE TABLE', 'VIEW')
       ORDER BY table_name
       LIMIT 1000`,
      [schema]
    )
    return (result.rows as Array<Record<string, unknown>>).map((row) => ({
      name: String(row.name ?? ''),
      type: /view/i.test(String(row.table_type ?? '')) ? 'view' : 'table',
      comment: String(row.comment ?? '').trim() || undefined
    }))
  })
}

export async function listPostgresColumns(
  target: PostgresTarget,
  schema: string,
  table: string
): Promise<SqlObjectColumn[]> {
  return withMetadataClient(target, async (client) => {
    const result = await client.query(
      `SELECT c.column_name AS name,
              c.data_type AS data_type,
              c.is_nullable AS is_nullable,
              col_description((quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass::oid,
                              c.ordinal_position) AS comment,
              EXISTS (
                SELECT 1
                FROM information_schema.table_constraints tc
                JOIN information_schema.key_column_usage kcu
                  ON tc.constraint_name = kcu.constraint_name
                 AND tc.table_schema = kcu.table_schema
                 AND tc.table_name = kcu.table_name
                WHERE tc.constraint_type = 'PRIMARY KEY'
                  AND tc.table_schema = c.table_schema
                  AND tc.table_name = c.table_name
                  AND kcu.column_name = c.column_name
              ) AS primary_key,
              (SELECT min(dest.relname || '.' || target.attname)
               FROM pg_constraint fk
               JOIN pg_class dest ON dest.oid = fk.confrelid
               JOIN pg_attribute target ON target.attrelid = dest.oid AND target.attnum = fk.confkey[1]
               WHERE fk.contype = 'f' AND array_length(fk.conkey,1) = 1
                 AND fk.conrelid = (quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass
                 AND fk.conkey[1] = c.ordinal_position
                 AND dest.relnamespace = to_regnamespace(quote_ident(c.table_schema))
               HAVING count(*) = 1) AS reference_name
       FROM information_schema.columns c
       WHERE c.table_schema = $1 AND c.table_name = $2
       ORDER BY c.ordinal_position
       LIMIT 500`,
      [schema, table]
    )
    return (result.rows as Array<Record<string, unknown>>).map((row) => ({
      name: String(row.name ?? ''),
      type: String(row.data_type ?? ''),
      nullable: String(row.is_nullable ?? '').toUpperCase() === 'YES',
      ...(typeof row.reference_name === 'string' && /^\w+\.\w+$/.test(row.reference_name)
        ? { references: { table: row.reference_name.split('.')[0], column: row.reference_name.split('.')[1] } } : {}),
      primaryKey: row.primary_key === true,
      comment: String(row.comment ?? '').trim() || undefined
    }))
  })
}

/** 把驱动错误转成可读中文，避免原始堆栈直接暴露给界面。 */
export function toFriendlyMessage(error: unknown): string {
  const code = (error as { code?: string }).code
  switch (code) {
    case '28P01':
    case '28000':
      return '用户名或密码错误'
    case '3D000':
      return '数据库不存在'
    case '42P01':
      return '表或视图不存在'
    case '42501':
      return '权限不足，无法执行该查询'
    case '57014':
      return '查询超时或已被取消'
    case 'ECONNREFUSED':
      return '目标端口拒绝连接'
    case 'ETIMEDOUT':
      return '连接超时'
    case 'ENOTFOUND':
      return '主机名无法解析'
    case 'EHOSTUNREACH':
      return '主机不可达'
    case '08001':
    case '08006':
      return '无法连接数据库，请检查地址与网络'
    default: {
      if (error instanceof Error) {
        if (/timeout/i.test(error.message)) return '查询超时（上限 15 秒）'
        return error.message
      }
      return '连接失败'
    }
  }
}
