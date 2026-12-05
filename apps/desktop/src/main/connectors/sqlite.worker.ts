import { constants, DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import type { QueryCell, SqlObjectColumn, SqlObjectTable } from '../../shared/api'
import { normalizeSqliteValue, SQLITE_ALLOWED_ACTIONS, toFriendlySqliteMessage } from './sqlite.shared'

/**
 * SQLite 工作线程：每次请求由主进程创建独立 worker，执行完即退出。
 * 用户查询连接启用 authorizer 白名单；元数据查询只执行固定 SQL。
 */

export interface SqliteQueryRequest {
  operation: 'query'
  filePath: string
  sql: string
  limit: number
}

export interface SqliteTestRequest {
  operation: 'test'
  filePath: string
}

export interface SqliteTablesRequest {
  operation: 'tables'
  filePath: string
}

export interface SqliteColumnsRequest {
  operation: 'columns'
  filePath: string
  table: string
}

export type SqliteWorkerRequest =
  | SqliteQueryRequest
  | SqliteTestRequest
  | SqliteTablesRequest
  | SqliteColumnsRequest

export type SqliteWorkerResponse =
  | {
      ok: true
      operation: 'query'
      columns: string[]
      rows: QueryCell[][]
      rowCount: number
      truncated: boolean
      durationMs: number
    }
  | { ok: true; operation: 'test'; durationMs: number }
  | { ok: true; operation: 'tables'; tables: SqlObjectTable[] }
  | { ok: true; operation: 'columns'; columns: SqlObjectColumn[] }
  | { ok: false; message: string }

function openDatabase(filePath: string, withAuthorizer: boolean): DatabaseSync {
  const database = new DatabaseSync(filePath, {
    readOnly: true,
    allowExtension: false,
    timeout: 2000
  })
  if (withAuthorizer) {
    database.setAuthorizer((actionCode) =>
      SQLITE_ALLOWED_ACTIONS.has(actionCode) ? constants.SQLITE_OK : constants.SQLITE_DENY
    )
  }
  return database
}

function runQuery(request: SqliteQueryRequest): SqliteWorkerResponse {
  const started = Date.now()
  const database = openDatabase(request.filePath, true)
  try {
    const statement = database.prepare(request.sql)
    statement.setReturnArrays(true)
    const columns = statement.columns().map((column) => column.name)
    const rows: QueryCell[][] = []
    let truncated = false
    // setReturnArrays(true) 后运行时按数组返回，类型声明仍是对象，这里按数组消费
    const iterator = statement.iterate() as unknown as Iterable<unknown[]>
    for (const row of iterator) {
      if (rows.length >= request.limit) {
        truncated = true
        break
      }
      rows.push(row.map(normalizeSqliteValue))
    }
    return {
      ok: true,
      operation: 'query',
      columns,
      rows,
      rowCount: rows.length,
      truncated,
      durationMs: Date.now() - started
    }
  } finally {
    database.close()
  }
}

function runTest(request: SqliteTestRequest): SqliteWorkerResponse {
  const started = Date.now()
  const database = openDatabase(request.filePath, false)
  try {
    // 读取 schema 才能真正校验文件头；SELECT 1 无法发现「不是数据库」的文件
    database.prepare('SELECT count(*) AS total FROM sqlite_master').all()
    return { ok: true, operation: 'test', durationMs: Date.now() - started }
  } finally {
    database.close()
  }
}

function runTables(request: SqliteTablesRequest): SqliteWorkerResponse {
  const database = openDatabase(request.filePath, false)
  try {
    const rows = database
      .prepare(
        `SELECT name, type
         FROM sqlite_master
         WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
         ORDER BY name
         LIMIT 1000`
      )
      .all() as Array<Record<string, unknown>>
    return {
      ok: true,
      operation: 'tables',
      tables: rows.map((row) => ({
        name: String(row.name ?? ''),
        type: String(row.type ?? '') === 'view' ? 'view' : 'table'
      }))
    }
  } finally {
    database.close()
  }
}

function runColumns(request: SqliteColumnsRequest): SqliteWorkerResponse {
  const database = openDatabase(request.filePath, false)
  try {
    const rows = database
      .prepare(
        `SELECT name, type, "notnull" AS not_null, pk
         FROM pragma_table_info(?)
         ORDER BY cid
         LIMIT 500`
      )
      .all(request.table) as Array<Record<string, unknown>>
    return {
      ok: true,
      operation: 'columns',
      columns: rows.map((row) => ({
        name: String(row.name ?? ''),
        type: String(row.type ?? ''),
        nullable: Number(row.not_null ?? 0) === 0,
        primaryKey: Number(row.pk ?? 0) > 0
      }))
    }
  } finally {
    database.close()
  }
}

function handle(request: SqliteWorkerRequest): SqliteWorkerResponse {
  switch (request.operation) {
    case 'query':
      return runQuery(request)
    case 'test':
      return runTest(request)
    case 'tables':
      return runTables(request)
    case 'columns':
      return runColumns(request)
    default:
      return { ok: false, message: '不支持的 SQLite 操作' }
  }
}

// 仅在 worker 线程内执行；导入本文件做纯函数测试时 parentPort 为空
if (parentPort) {
  const port = parentPort
  try {
    port.postMessage(handle(workerData as SqliteWorkerRequest))
  } catch (error) {
    port.postMessage({ ok: false, message: toFriendlySqliteMessage(error) })
  }
}
