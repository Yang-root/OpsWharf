import { writeFile } from 'node:fs/promises'
import { BrowserWindow, dialog } from 'electron'
import type {
  BatchMysqlInput,
  BatchMysqlItem,
  BatchMysqlResult,
  ExportAllInput,
  ExportCsvInput,
  ExportCsvResult,
  ExportResultInput,
  QueryCell,
  QueryImpact,
  QueryImpactInput,
  QueryInput,
  QueryPageInput,
  QueryResult,
  QueryWriteInput,
  QueryWriteResult,
  SqlWriteKind
} from '../../shared/api'
import {
  estimateMysqlWriteImpact,
  runMysqlQuery,
  runMysqlWrite,
  type MysqlTarget
} from '../connectors/mysql.connector'
import {
  estimatePostgresWriteImpact,
  runPostgresQuery,
  runPostgresWrite,
  type PostgresTarget
} from '../connectors/postgres.connector'
import { runSqliteQuery } from '../connectors/sqlite.connector'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { appendAiAudit, summarizeAuditArgs } from '../ai/audit'
import { getSecret } from '../models/secret.store'
import { assertReadOnlySql } from './sql-guard'
import { dialectOf } from './sql-dialect'
import { sslOptionsFor } from '../connectors/tls-options'
import {
  buildPageSql,
  finalizePageResult,
  isPageableSelect,
  QUERY_PAGE_LIMIT
} from './query-page'
import { assertWriteSql, isWriteSql } from './sql-write-guard'

async function findConnection(connectionId: string): Promise<StoredConnection> {
  const items = await readConnections()
  const connection = items.find((item) => item.id === connectionId)
  if (!connection) throw new Error('连接不存在')
  return connection
}

async function findWritableSqlConnection(connectionId: string): Promise<StoredConnection> {
  const connection = await findConnection(connectionId)
  if (connection.type !== 'mysql' && connection.type !== 'postgres') {
    throw new Error('写操作仅支持 MySQL / PostgreSQL 连接')
  }
  return connection
}

async function findWritableMysqlConnection(connectionId: string): Promise<StoredConnection> {
  const connection = await findWritableSqlConnection(connectionId)
  if (connection.type !== 'mysql') throw new Error('写操作仅支持 MySQL 连接')
  return connection
}

async function findWritablePostgresConnection(connectionId: string): Promise<StoredConnection> {
  const connection = await findWritableSqlConnection(connectionId)
  if (connection.type !== 'postgres') throw new Error('写操作仅支持 PostgreSQL 连接')
  return connection
}

async function resolveTarget(connection: StoredConnection): Promise<MysqlTarget> {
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

async function resolvePostgresTarget(connection: StoredConnection): Promise<PostgresTarget> {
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

export async function runQuery(input: QueryInput): Promise<QueryResult> {
  // 先取连接再校验：方言决定 # 是注释还是运算符，不能按默认方言猜
  const connection = await findConnection(input.connectionId)
  const sql = assertReadOnlySql(input.sql, dialectOf(connection.type))

  if ((connection.type === 'mysql' || connection.type === 'postgres') &&
      isPageableSelect(sql, dialectOf(connection.type))) {
    return queryPage(connection, sql, 0, QUERY_PAGE_LIMIT)
  }

  let result: QueryResult
  if (connection.type === 'postgres') {
    const target = await resolvePostgresTarget(connection)
    result = await runPostgresQuery(target, sql)
  } else if (connection.type === 'mysql') {
    const target = await resolveTarget(connection)
    result = await runMysqlQuery(target, sql)
  } else if (connection.type === 'sqlite') {
    result = await runSqliteQuery({ filePath: connection.filePath ?? '' }, sql)
  } else {
    throw new Error('当前仅支持 MySQL / PostgreSQL / SQLite 查询')
  }

  return {
    ...result,
    page: {
      offset: 0,
      limit: QUERY_PAGE_LIMIT,
      pageable: isPageableSelect(sql, dialectOf(connection.type)),
      hasMore: result.rowCount > result.rows.length
    }
  }
}

/** 翻页查询：仅 SELECT，使用只读子查询包装，多取 1 行判断下一页。 */
export async function runQueryPage(input: QueryPageInput): Promise<QueryResult> {
  const connection = await findConnection(input.connectionId)
  const sql = assertReadOnlySql(input.sql, dialectOf(connection.type))
  if (!isPageableSelect(sql, dialectOf(connection.type))) throw new Error('只有 SELECT 查询支持分页')

  return queryPage(connection, sql, input.offset, input.limit ?? QUERY_PAGE_LIMIT)
}

async function queryPage(connection: StoredConnection, sql: string, offset: number, limit: number): Promise<QueryResult> {
  const wrapped = buildPageSql(sql, offset, limit, dialectOf(connection.type))

  let base: QueryResult
  if (connection.type === 'postgres') {
    const target = await resolvePostgresTarget(connection)
    base = await runPostgresQuery(target, wrapped, limit + 1)
  } else if (connection.type === 'mysql') {
    const target = await resolveTarget(connection)
    base = await runMysqlQuery(target, wrapped, limit + 1)
  } else if (connection.type === 'sqlite') {
    base = await runSqliteQuery(
      { filePath: connection.filePath ?? '' },
      wrapped,
      limit + 1
    )
  } else {
    throw new Error('当前仅支持 MySQL / PostgreSQL / SQLite 查询')
  }

  const result = finalizePageResult(base, offset, limit)
  if (result.page) result.page.pageable = true
  return result
}

export interface SqlWritePreview {
  kind: SqlWriteKind
  statement: string
  estimatedRows: number | null
}

/** MySQL 写语句预览：只读连接在这里就拒绝，不连接数据库执行任何写。 */
export async function inspectMysqlWrite(input: QueryImpactInput): Promise<SqlWritePreview> {
  const connection = await findWritableMysqlConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')
  const { kind, statement } = assertWriteSql(input.sql, 'mysql')

  const target = await resolveTarget(connection)
  const estimatedRows = await estimateMysqlWriteImpact(target, statement, kind)
  return { kind, statement, estimatedRows }
}

/** PostgreSQL 写语句预览：EXPLAIN 在只读会话中执行，不会修改数据。 */
export async function inspectPostgresWrite(input: QueryImpactInput): Promise<SqlWritePreview> {
  const connection = await findWritablePostgresConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')
  const { kind, statement } = assertWriteSql(input.sql, 'postgres')

  const target = await resolvePostgresTarget(connection)
  const estimatedRows = await estimatePostgresWriteImpact(target, statement)
  return { kind, statement, estimatedRows }
}

/** 执行前分类：只读返回 mode=read，写语句附带预估供确认框展示。 */
export async function planQuery(input: QueryImpactInput): Promise<QueryImpact> {
  // 方言与语句分类都依赖连接类型，先取连接
  const connection = await findConnection(input.connectionId)
  if (
    connection.type !== 'mysql' &&
    connection.type !== 'postgres' &&
    connection.type !== 'sqlite'
  ) {
    throw new Error('当前仅支持 MySQL / PostgreSQL / SQLite 查询')
  }
  const dialect = dialectOf(connection.type)

  if (!isWriteSql(input.sql, dialect)) {
    const statement = assertReadOnlySql(input.sql, dialect)
    return { mode: 'read', kind: null, statement, estimatedRows: null }
  }

  // SQLite 没有写链路，在进入审批 / 执行前就明确拒绝
  if (connection.type === 'sqlite') throw new Error('SQLite 连接仅支持只读查询')

  const writable = await findWritableSqlConnection(input.connectionId)
  const preview =
    writable.type === 'postgres'
      ? await inspectPostgresWrite(input)
      : await inspectMysqlWrite(input)
  return { mode: 'write', ...preview }
}

async function executeSqlWrite(
  connection: StoredConnection,
  statement: string
): Promise<{ affectedRows: number; durationMs: number }> {
  if (connection.type === 'postgres') {
    const target = await resolvePostgresTarget(connection)
    return runPostgresWrite(target, statement)
  }
  if (connection.type === 'mysql') {
    const target = await resolveTarget(connection)
    return runMysqlWrite(target, statement)
  }
  throw new Error('写操作仅支持 MySQL / PostgreSQL 连接')
}

/** Agent MySQL 写工具的执行入口；只读与确认由调用方在此之前完成。 */
export async function executeMysqlWrite(input: {
  connectionId: string
  sql: string
}): Promise<QueryWriteResult> {
  const connection = await findWritableMysqlConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')
  const { kind, statement } = assertWriteSql(input.sql, 'mysql')

  const result = await executeSqlWrite(connection, statement)
  return { kind, affectedRows: result.affectedRows, durationMs: result.durationMs }
}

/** Agent PostgreSQL 写工具的执行入口；只读与确认由调用方在此之前完成。 */
export async function executePostgresWrite(input: {
  connectionId: string
  sql: string
}): Promise<QueryWriteResult> {
  const connection = await findWritablePostgresConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')
  const { kind, statement } = assertWriteSql(input.sql, 'postgres')

  const result = await executeSqlWrite(connection, statement)
  return { kind, affectedRows: result.affectedRows, durationMs: result.durationMs }
}

/** 本地工作区写入口：先校验连接名二次确认，再执行并落审计。 */
export async function runWriteQuery(input: QueryWriteInput): Promise<QueryWriteResult> {
  const connection = await findWritableSqlConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')
  const { kind, statement } = assertWriteSql(input.sql, dialectOf(connection.type))
  if (input.confirmText.trim() !== connection.name.trim()) {
    throw new Error('确认文本与连接名称不一致，未执行')
  }

  const tool = connection.type === 'postgres' ? 'ui_postgres_write' : 'ui_mysql_write'
  const started = Date.now()
  try {
    const result = await executeSqlWrite(connection, statement)
    void appendAiAudit({
      at: new Date().toISOString(),
      source: 'user',
      tool,
      connectionId: connection.id,
      status: 'ok',
      durationMs: result.durationMs,
      approval: 'allowed',
      confirmedBy: 'local-user',
      args: summarizeAuditArgs({ sql: statement, kind })
    })
    return { kind, affectedRows: result.affectedRows, durationMs: result.durationMs }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    void appendAiAudit({
      at: new Date().toISOString(),
      source: 'user',
      tool,
      connectionId: connection.id,
      status: 'error',
      durationMs: Date.now() - started,
      approval: 'allowed',
      confirmedBy: 'local-user',
      args: summarizeAuditArgs({ sql: statement, kind }),
      error: message
    })
    throw cause
  }
}

function escapeCell(value: QueryCell): string {
  if (value === null) return ''
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

const MAX_BATCH = 10

/**
 * 批量只读查询：先整体做只读校验，写语句在进入循环前就拒绝（P4-16）。
 * 每台连接独立执行，失败只标记该项，不影响其他主机。
 */
export async function runBatchQuery(input: BatchMysqlInput): Promise<BatchMysqlResult> {
  const sql = assertReadOnlySql(input.sql, 'mysql')
  const ids = [...new Set(input.connectionIds)].filter(Boolean)
  if (ids.length === 0) throw new Error('请选择至少一个 MySQL 连接')
  if (ids.length > MAX_BATCH) throw new Error(`批量最多 ${MAX_BATCH} 个连接`)

  const connections = await readConnections()
  const items: BatchMysqlItem[] = []

  for (const id of ids) {
    const started = Date.now()
    const connection = connections.find((item) => item.id === id)
    const name = connection?.name ?? id

    try {
      if (!connection) throw new Error('连接不存在')
      if (connection.type !== 'mysql') throw new Error('该连接不是 MySQL 类型')
      const target = await resolveTarget(connection)
      const result = isPageableSelect(sql, 'mysql')
        ? finalizePageResult(await runMysqlQuery(target, buildPageSql(sql, 0, QUERY_PAGE_LIMIT), QUERY_PAGE_LIMIT + 1), 0, QUERY_PAGE_LIMIT)
        : await runMysqlQuery(target, sql)
      items.push({
        connectionId: id,
        name,
        ok: true,
        result,
        durationMs: Date.now() - started
      })
    } catch (cause) {
      items.push({
        connectionId: id,
        name,
        ok: false,
        error: cause instanceof Error ? cause.message : String(cause),
        durationMs: Date.now() - started
      })
    }
  }

  return { items }
}

function toCsv(columns: string[], rows: QueryCell[][]): string {
  const lines = [columns.map(escapeCell).join(',')]
  for (const row of rows) {
    lines.push(row.map(escapeCell).join(','))
  }
  return lines.join('\r\n')
}

function rowsToObjects(columns: string[], rows: QueryCell[][]): Record<string, QueryCell>[] {
  return rows.map((row) => {
    const record: Record<string, QueryCell> = {}
    columns.forEach((column, index) => {
      record[column] = row[index] ?? null
    })
    return record
  })
}

async function saveFile(
  defaultName: string,
  extension: 'csv' | 'json',
  content: string
): Promise<ExportCsvResult> {
  const name = defaultName.toLowerCase().endsWith(`.${extension}`)
    ? defaultName
    : `${defaultName}.${extension}`
  const options = {
    defaultPath: name,
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const result = focused
    ? await dialog.showSaveDialog(focused, options)
    : await dialog.showSaveDialog(options)

  if (result.canceled || !result.filePath) return { saved: false }

  await writeFile(result.filePath, content, 'utf8')
  return { saved: true, path: result.filePath }
}

export async function exportCsv(input: ExportCsvInput): Promise<ExportCsvResult> {
  // 带 BOM，Excel 打开中文不乱码
  return saveFile(input.defaultName, 'csv', `\ufeff${toCsv(input.columns, input.rows)}`)
}

/** 单结果导出：CSV 保留表格形态，JSON 转成对象数组。 */
export async function exportResult(input: ExportResultInput): Promise<ExportCsvResult> {
  if (input.format === 'json') {
    return saveFile(
      input.defaultName,
      'json',
      JSON.stringify(rowsToObjects(input.columns, input.rows), null, 2)
    )
  }
  return saveFile(input.defaultName, 'csv', `\ufeff${toCsv(input.columns, input.rows)}`)
}

/** 导出全部 SQL Tab 结果，统一为 JSON 数据集数组。 */
export async function exportAll(input: ExportAllInput): Promise<ExportCsvResult> {
  if (input.datasets.length === 0) throw new Error('没有可导出的结果')

  const payload = {
    exportedAt: new Date().toISOString(),
    datasets: input.datasets.map((dataset) => ({
      name: dataset.name,
      columns: dataset.columns,
      rows: dataset.rows
    }))
  }
  return saveFile(input.defaultName, 'json', JSON.stringify(payload, null, 2))
}
