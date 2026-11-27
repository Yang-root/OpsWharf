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
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { appendAiAudit, summarizeAuditArgs } from '../ai/audit'
import { getSecret } from '../models/secret.store'
import { assertReadOnlySql } from './sql-guard'
import { assertWriteSql, isWriteSql } from './sql-write-guard'

async function findMysqlConnection(connectionId: string): Promise<StoredConnection> {
  const items = await readConnections()
  const connection = items.find((item) => item.id === connectionId)
  if (!connection) throw new Error('连接不存在')
  if (connection.type !== 'mysql') throw new Error('当前仅支持 MySQL 查询')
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
    database: connection.database
  }
}

export async function runQuery(input: QueryInput): Promise<QueryResult> {
  const sql = assertReadOnlySql(input.sql)
  const connection = await findMysqlConnection(input.connectionId)
  const target = await resolveTarget(connection)
  return runMysqlQuery(target, sql)
}

export interface MysqlWritePreview {
  kind: SqlWriteKind
  statement: string
  estimatedRows: number | null
}

/** 写语句预览：只读连接在这里就拒绝，不连接数据库执行任何写。 */
export async function inspectMysqlWrite(input: QueryImpactInput): Promise<MysqlWritePreview> {
  const { kind, statement } = assertWriteSql(input.sql)
  const connection = await findMysqlConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')

  const target = await resolveTarget(connection)
  const estimatedRows = await estimateMysqlWriteImpact(target, statement, kind)
  return { kind, statement, estimatedRows }
}

/** 执行前分类：只读返回 mode=read，写语句附带预估供确认框展示。 */
export async function planQuery(input: QueryImpactInput): Promise<QueryImpact> {
  if (!isWriteSql(input.sql)) {
    const statement = assertReadOnlySql(input.sql)
    await findMysqlConnection(input.connectionId)
    return { mode: 'read', kind: null, statement, estimatedRows: null }
  }

  const preview = await inspectMysqlWrite(input)
  return { mode: 'write', ...preview }
}

/** Agent 写工具的执行入口；只读与确认由调用方在此之前完成。 */
export async function executeMysqlWrite(input: {
  connectionId: string
  sql: string
}): Promise<QueryWriteResult> {
  const { kind, statement } = assertWriteSql(input.sql)
  const connection = await findMysqlConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')

  const target = await resolveTarget(connection)
  const result = await runMysqlWrite(target, statement)
  return { kind, affectedRows: result.affectedRows, durationMs: result.durationMs }
}

/** 本地工作区写入口：先校验连接名二次确认，再执行并落审计。 */
export async function runWriteQuery(input: QueryWriteInput): Promise<QueryWriteResult> {
  const { kind, statement } = assertWriteSql(input.sql)
  const connection = await findMysqlConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')
  if (input.confirmText.trim() !== connection.name.trim()) {
    throw new Error('确认文本与连接名称不一致，未执行')
  }

  const target = await resolveTarget(connection)
  const started = Date.now()
  try {
    const result = await runMysqlWrite(target, statement)
    void appendAiAudit({
      at: new Date().toISOString(),
      source: 'user',
      tool: 'ui_mysql_write',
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
      tool: 'ui_mysql_write',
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
  const sql = assertReadOnlySql(input.sql)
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
      const result = await runMysqlQuery(target, sql)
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
