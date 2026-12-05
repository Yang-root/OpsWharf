import type {
  RedisAnalyzeInput,
  RedisCommandInput,
  RedisCommandPlan,
  RedisCommandResult,
  RedisDetailInput,
  RedisKeyDetail,
  RedisOverview,
  RedisOverviewInput,
  RedisScanInput,
  RedisScanResult,
  RedisWriteInput,
  RedisWriteResult
} from '../../shared/api'
import {
  executeRedisCommand,
  executeRedisWrite,
  getRedisOverview,
  inspectRedisKey,
  readRedisInfoSection,
  scanRedisKeys,
  type RedisInfoSection,
  type RedisTarget
} from '../connectors/redis.connector'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { appendAiAudit, summarizeAuditArgs } from '../ai/audit'
import { getSecret } from '../models/secret.store'
import { planRedisCommand } from './redis-write-guard'

const MAX_KEY_LENGTH = 512

interface ResolvedRedis {
  connection: StoredConnection
  target: RedisTarget
}

async function resolveConnection(connectionId: string): Promise<ResolvedRedis> {
  const items = await readConnections()
  const connection = items.find((item) => item.id === connectionId)
  if (!connection) throw new Error('连接不存在')
  if (connection.type !== 'redis') throw new Error('该连接不是 Redis 类型')

  const password = (await getSecret(connection.id)) ?? ''
  return {
    connection,
    target: {
      host: connection.host,
      port: connection.port,
      username: connection.username,
      password
    }
  }
}

async function resolveTarget(connectionId: string): Promise<RedisTarget> {
  return (await resolveConnection(connectionId)).target
}

function assertDb(db: number): number {
  if (!Number.isInteger(db) || db < 0 || db > 99) throw new Error('库索引需在 0-99 之间')
  return db
}

function normalizePattern(pattern?: string): string | undefined {
  const text = pattern?.trim()
  if (!text) return undefined
  if (text.length > 200) throw new Error('pattern 最多 200 个字符')
  if (/[\u0000-\u001f]/.test(text)) throw new Error('pattern 含非法字符')
  return text
}

function assertKey(key: string): string {
  if (!key) throw new Error('键名不能为空')
  if (key.length > MAX_KEY_LENGTH) throw new Error('键名最多 512 个字符')
  return key
}

export async function getOverview(input: RedisOverviewInput): Promise<RedisOverview> {
  const target = await resolveTarget(input.connectionId)
  return getRedisOverview(target)
}

/** 巡检专用：读取固定 INFO 分区，不经过用户命令白名单。 */
export async function readInspectionInfo(
  connectionId: string,
  section: RedisInfoSection
): Promise<string> {
  const target = await resolveTarget(connectionId)
  return readRedisInfoSection(target, section)
}

export async function scan(input: RedisScanInput): Promise<RedisScanResult> {
  const target = await resolveTarget(input.connectionId)
  const db = assertDb(input.db)
  return scanRedisKeys(target, db, input.cursor ?? '0', normalizePattern(input.pattern), input.count)
}

export async function inspect(input: RedisDetailInput): Promise<RedisKeyDetail> {
  const target = await resolveTarget(input.connectionId)
  const db = assertDb(input.db)
  return inspectRedisKey(target, db, assertKey(input.key))
}

export async function command(input: RedisCommandInput): Promise<RedisCommandResult> {
  const target = await resolveTarget(input.connectionId)
  const db = assertDb(input.db)
  return executeRedisCommand(target, db, input.command)
}

/** 命令分类：不连接数据库，只决定界面是否弹确认框。 */
export function analyzeCommand(input: RedisAnalyzeInput): RedisCommandPlan {
  const plan = planRedisCommand(input.command)
  return { mode: plan.mode, command: plan.command, keys: plan.keys }
}

export interface RedisWritePreview {
  command: string
  keys: string[]
}

/** Agent 写工具预览：只读连接与写守卫在这里先拒绝，再交给界面审批。 */
export async function inspectRedisWrite(input: {
  connectionId: string
  db: number
  command: string
}): Promise<RedisWritePreview> {
  const { connection } = await resolveConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')

  assertDb(input.db)
  const plan = planRedisCommand(input.command)
  if (plan.mode !== 'write') throw new Error('该命令不是写命令，请改用只读命令工具')
  return { command: [plan.command, ...plan.args].join(' '), keys: plan.keys }
}

/** Agent 写工具执行入口；审批由 MCP 包装层在此之前完成。 */
export async function executeRedisWriteCommand(input: {
  connectionId: string
  db: number
  command: string
}): Promise<RedisWriteResult> {
  const { connection, target } = await resolveConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')

  const db = assertDb(input.db)
  return executeRedisWrite(target, db, input.command)
}

/** 本地写入口：只读连接、确认文本、写守卫与审计都在这一层收口。 */
export async function writeCommand(input: RedisWriteInput): Promise<RedisWriteResult> {
  const { connection, target } = await resolveConnection(input.connectionId)
  if (connection.readonly) throw new Error('该连接为只读，禁止写操作')
  if (input.confirmText.trim() !== connection.name.trim()) {
    throw new Error('确认文本与连接名称不一致，未执行')
  }

  const db = assertDb(input.db)
  const started = Date.now()
  try {
    const result = await executeRedisWrite(target, db, input.command)
    void appendAiAudit({
      at: new Date().toISOString(),
      source: 'user',
      tool: 'ui_redis_write',
      connectionId: connection.id,
      status: 'ok',
      durationMs: result.durationMs,
      approval: 'allowed',
      confirmedBy: 'local-user',
      args: summarizeAuditArgs({ command: input.command, db })
    })
    return result
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    void appendAiAudit({
      at: new Date().toISOString(),
      source: 'user',
      tool: 'ui_redis_write',
      connectionId: connection.id,
      status: 'error',
      durationMs: Date.now() - started,
      approval: 'allowed',
      confirmedBy: 'local-user',
      args: summarizeAuditArgs({ command: input.command, db }),
      error: message
    })
    throw cause
  }
}
