import type {
  SqlExplainCompareInput,
  SqlExplainInput,
  SqlOptimizationCompare,
  SqlOptimizationReport,
  SqlOptimizeDialect
} from '../../shared/api'
import { explainMysqlQuery } from '../connectors/mysql.connector'
import { explainPostgresQuery } from '../connectors/postgres.connector'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { sslOptionsFor } from '../connectors/tls-options'
import { getSecret } from '../models/secret.store'
import {
  MAX_RAW_PLAN_CHARS,
  assertExplainableSql,
  buildComparison,
  buildSuggestions,
  parseExplainPlan
} from './sql-optimize.model'

interface ResolvedConnection {
  connection: StoredConnection
  dialect: SqlOptimizeDialect
}

async function resolveConnection(connectionId: string): Promise<ResolvedConnection> {
  const connections = await readConnections()
  const connection = connections.find((item) => item.id === connectionId)
  if (!connection) throw new Error('连接不存在')
  if (connection.type !== 'mysql' && connection.type !== 'postgres') {
    throw new Error('SQL 优化仅支持 MySQL / PostgreSQL 连接')
  }
  return { connection, dialect: connection.type }
}

function clampRawPlan(raw: string): string {
  return raw.length > MAX_RAW_PLAN_CHARS
    ? `${raw.slice(0, MAX_RAW_PLAN_CHARS)}\n…（计划已截断）`
    : raw
}

/** 执行只读 EXPLAIN 并生成归一化报告；不执行原 SQL。 */
export async function explainSql(input: SqlExplainInput): Promise<SqlOptimizationReport> {
  const { connection, dialect } = await resolveConnection(input.connectionId)
  const sql = assertExplainableSql(input.sql, dialect)

  const password = await getSecret(connection.id)
  if (!password) throw new Error('该连接未保存密码，请编辑连接后重新输入')
  const target = {
    host: connection.host,
    port: connection.port,
    username: connection.username,
    password,
    database: connection.database,
    ssl: sslOptionsFor(connection)
  }

  const raw =
    dialect === 'mysql'
      ? await explainMysqlQuery(target, sql)
      : await explainPostgresQuery(target, sql)

  const parsed = parseExplainPlan(raw.raw, dialect)
  return {
    dialect,
    sql,
    nodes: parsed.nodes,
    warnings: parsed.warnings,
    totalCost: parsed.totalCost,
    totalRows: parsed.totalRows,
    rawPlan: clampRawPlan(raw.raw),
    durationMs: raw.durationMs,
    suggestions: buildSuggestions({
      dialect,
      sql,
      nodes: parsed.nodes,
      warnings: parsed.warnings
    })
  }
}

/** 对比原始 SQL 与候选 SQL 的 EXPLAIN 计划；两者都必须是单条 SELECT。 */
export async function compareSqlPlans(
  input: SqlExplainCompareInput
): Promise<SqlOptimizationCompare> {
  const original = await explainSql({
    connectionId: input.connectionId,
    sql: input.sql
  })

  let candidate: SqlOptimizationReport
  try {
    candidate = await explainSql({
      connectionId: input.connectionId,
      sql: input.candidateSql
    })
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`候选 SQL 分析失败：${message}`)
  }

  return buildComparison(original, candidate)
}
