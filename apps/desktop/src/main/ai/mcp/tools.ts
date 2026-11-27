import { readConnections } from '../../models/connection.repository'
import {
  command as runRedisCommand,
  executeRedisWriteCommand,
  getOverview,
  inspect,
  inspectRedisWrite,
  scan
} from '../../services/redis.service'
import { assertReadOnlyRedisCommand } from '../../services/redis-guard'
import { executeMysqlWrite, inspectMysqlWrite, runQuery } from '../../services/query.service'
import {
  listConnectionDir,
  readConnectionMetrics,
  writeConnectionFile
} from '../../services/ssh.service'
import { summarizeAuditArgs, type AiAuditEntry } from '../audit'
import { assertInScope } from '../scope'
import type { McpToolDefinition } from './server'

export interface AgentApprovalInput {
  title: string
  /** 待执行的 SQL / 命令预览 */
  detail?: string
  kind?: string
}

export interface OpsToolOptions {
  /** 当前 prompt 的连接作用域；null 表示不限制。 */
  scope: () => ReadonlySet<string> | null
  audit: (entry: AiAuditEntry) => void | Promise<void>
  /** 写工具调用前的界面审批；无界面、超时或拒绝都返回 false。 */
  requestApproval: (request: AgentApprovalInput) => Promise<boolean>
}

const CONNECTION_ID = {
  type: 'string',
  description: '连接 ID，先调用 ops_list_connections 获取'
} as const

function requiredString(input: Record<string, unknown>, field: string): string {
  const value = input[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`参数 ${field} 必须是非空字符串`)
  }
  return value
}

function optionalString(input: Record<string, unknown>, field: string): string | undefined {
  const value = input[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`参数 ${field} 必须是字符串`)
  return value
}

function optionalNumber(input: Record<string, unknown>, field: string): number | undefined {
  const value = input[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`参数 ${field} 必须是数字`)
  }
  return value
}

function requiredDb(input: Record<string, unknown>): number {
  const db = optionalNumber(input, 'db')
  if (db === undefined) throw new Error('参数 db 必填')
  if (!Number.isInteger(db) || db < 0 || db > 99) throw new Error('参数 db 需在 0-99 之间')
  return db
}

/**
 * 注册运维只读工具。
 * 所有写操作、任意命令执行、文件与网络能力都不在此暴露。
 */
export function createOpsTools(options: OpsToolOptions): McpToolDefinition[] {
  /** 统一做作用域校验与审计；作用域检查先于任何连接解析。 */
  function guarded(
    name: string,
    handler: (input: Record<string, unknown>) => Promise<unknown>
  ): (input: Record<string, unknown>) => Promise<unknown> {
    return async (input) => {
      const started = Date.now()
      const connectionId = typeof input.connectionId === 'string' ? input.connectionId : undefined
      const base = {
        at: new Date().toISOString(),
        source: 'agent' as const,
        tool: name,
        connectionId,
        args: summarizeAuditArgs(input)
      }

      try {
        if (connectionId) assertInScope(options.scope(), connectionId)
        const result = await handler(input)
        void options.audit({ ...base, status: 'ok', durationMs: Date.now() - started })
        return result
      } catch (cause) {
        void options.audit({
          ...base,
          status: 'error',
          durationMs: Date.now() - started,
          error: cause instanceof Error ? cause.message : String(cause)
        })
        throw cause
      }
    }
  }

  /** 写工具包装：在范围与审计之外，额外记录审批结果。 */
  function guardedWrite(
    name: string,
    handler: (
      input: Record<string, unknown>,
      markApproval: (approval: 'allowed' | 'denied') => void
    ) => Promise<unknown>
  ): (input: Record<string, unknown>) => Promise<unknown> {
    return async (input) => {
      const started = Date.now()
      const connectionId = typeof input.connectionId === 'string' ? input.connectionId : undefined
      let approval: 'allowed' | 'denied' | undefined
      const base = {
        at: new Date().toISOString(),
        source: 'agent' as const,
        tool: name,
        connectionId,
        args: summarizeAuditArgs(input)
      }

      try {
        if (connectionId) assertInScope(options.scope(), connectionId)
        const result = await handler(input, (value) => {
          approval = value
        })
        void options.audit({
          ...base,
          status: 'ok',
          durationMs: Date.now() - started,
          ...(approval ? { approval, confirmedBy: 'local-user' } : {})
        })
        return result
      } catch (cause) {
        void options.audit({
          ...base,
          status: 'error',
          durationMs: Date.now() - started,
          error: cause instanceof Error ? cause.message : String(cause),
          ...(approval ? { approval, confirmedBy: 'local-user' } : {})
        })
        throw cause
      }
    }
  }

  return [
    {
      name: 'ops_list_connections',
      description:
        '列出本机保存的运维连接（MySQL / Redis / SSH）的元数据，不包含密码或私钥。返回的 id 用于其他工具。当前任务有作用域时只返回授权范围内的连接。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler: guarded('ops_list_connections', async () => {
        const items = await readConnections()
        const scope = options.scope()
        return items
          .filter((item) => scope === null || scope.has(item.id))
          .map((item) => ({
            id: item.id,
            name: item.name,
            type: item.type,
            host: item.host,
            port: item.port,
            database: item.database,
            env: item.env,
            readonly: item.readonly
          }))
      })
    },
    {
      name: 'ops_mysql_query',
      description:
        '在指定 MySQL 连接上执行只读查询。仅允许单条 SELECT / SHOW / EXPLAIN / DESC 语句，禁止写操作与多语句。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          sql: { type: 'string', description: '单条只读 SQL' }
        },
        required: ['connectionId', 'sql'],
        additionalProperties: false
      },
      handler: guarded('ops_mysql_query', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const sql = requiredString(input, 'sql')
        return runQuery({ connectionId, sql })
      })
    },
    {
      name: 'ops_redis_overview',
      description: '查看 Redis 实例版本、库数量与各库键数量。',
      inputSchema: {
        type: 'object',
        properties: { connectionId: CONNECTION_ID },
        required: ['connectionId'],
        additionalProperties: false
      },
      handler: guarded('ops_redis_overview', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        return getOverview({ connectionId })
      })
    },
    {
      name: 'ops_redis_scan',
      description:
        '按游标扫描 Redis 键，支持 MATCH 模式与 COUNT；单次最多返回 500 个键。不要使用 KEYS。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          db: { type: 'integer', minimum: 0, maximum: 99, description: 'Redis 库索引' },
          cursor: { type: 'string', description: '游标，首次传 0' },
          pattern: { type: 'string', description: '可选 MATCH 模式，如 user:*' },
          count: { type: 'integer', minimum: 1, maximum: 500, description: '可选扫描数量' }
        },
        required: ['connectionId', 'db'],
        additionalProperties: false
      },
      handler: guarded('ops_redis_scan', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const db = requiredDb(input)
        return scan({
          connectionId,
          db,
          cursor: optionalString(input, 'cursor') ?? '0',
          pattern: optionalString(input, 'pattern'),
          count: optionalNumber(input, 'count')
        })
      })
    },
    {
      name: 'ops_redis_inspect',
      description: '查看单个 Redis 键的类型、TTL 与部分内容（单次最多 200 个元素）。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          db: { type: 'integer', minimum: 0, maximum: 99 },
          key: { type: 'string', description: '键名' }
        },
        required: ['connectionId', 'db', 'key'],
        additionalProperties: false
      },
      handler: guarded('ops_redis_inspect', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const db = requiredDb(input)
        const key = requiredString(input, 'key')
        return inspect({ connectionId, db, key })
      })
    },
    {
      name: 'ops_redis_command',
      description:
        '执行一条只读 Redis 命令（GET、MGET、HGETALL、SCAN、INFO、LRANGE 等白名单）。写命令、阻塞命令与 KEYS 一律拒绝。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          db: { type: 'integer', minimum: 0, maximum: 99 },
          command: { type: 'string', description: '单条只读命令，例如 GET user:1' }
        },
        required: ['connectionId', 'db', 'command'],
        additionalProperties: false
      },
      handler: guarded('ops_redis_command', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const db = requiredDb(input)
        const command = requiredString(input, 'command')
        const parsed = assertReadOnlyRedisCommand(command)
        return runRedisCommand({
          connectionId,
          db,
          command: [parsed.command, ...parsed.args].join(' ')
        })
      })
    },
    {
      name: 'ops_ssh_metrics',
      description:
        '采集指定 SSH 主机的负载、CPU 核数、内存、磁盘与运行时长。只执行固定只读模板，不接受任意命令。',
      inputSchema: {
        type: 'object',
        properties: { connectionId: CONNECTION_ID },
        required: ['connectionId'],
        additionalProperties: false
      },
      handler: guarded('ops_ssh_metrics', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        return readConnectionMetrics(connectionId)
      })
    },
    {
      name: 'ops_mysql_write',
      description:
        '执行单条 MySQL 写语句（INSERT / UPDATE / DELETE）。UPDATE / DELETE 必须带 WHERE，禁止 DDL 与多语句。执行前会向用户请求审批并展示预估影响行数；用户拒绝、超时或界面不可用时不会执行。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          sql: { type: 'string', description: '单条 INSERT / UPDATE / DELETE 语句，UPDATE/DELETE 必须带 WHERE' }
        },
        required: ['connectionId', 'sql'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_mysql_write', async (input, markApproval) => {
        const connectionId = requiredString(input, 'connectionId')
        const sql = requiredString(input, 'sql')
        const preview = await inspectMysqlWrite({ connectionId, sql })

        const approved = await options.requestApproval({
          title: `执行 MySQL ${preview.kind.toUpperCase()}（预估影响 ${preview.estimatedRows ?? '未知'} 行）`,
          kind: 'edit',
          detail: preview.statement
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝执行写操作，已取消')

        return executeMysqlWrite({ connectionId, sql })
      })
    },
    {
      name: 'ops_redis_write',
      description:
        '执行一条 Redis 写命令（SET / DEL / HSET / EXPIRE 等白名单）。FLUSHALL、CONFIG、EVAL、KEYS 等永久禁用。执行前会向用户请求审批并展示命令与涉及键；用户拒绝、超时或界面不可用时不会执行。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          db: { type: 'integer', minimum: 0, maximum: 99, description: 'Redis 库索引' },
          command: { type: 'string', description: '单条写命令，例如 SET user:1 alice' }
        },
        required: ['connectionId', 'db', 'command'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_redis_write', async (input, markApproval) => {
        const connectionId = requiredString(input, 'connectionId')
        const db = requiredDb(input)
        const command = requiredString(input, 'command')
        const preview = await inspectRedisWrite({ connectionId, db, command })

        const approved = await options.requestApproval({
          title: `执行 Redis ${preview.command}`,
          kind: 'edit',
          detail:
            preview.keys.length > 0
              ? `${preview.command}\n涉及键：${preview.keys.join(', ')}`
              : preview.command
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝执行写操作，已取消')

        return executeRedisWriteCommand({ connectionId, db, command })
      })
    },
    {
      name: 'ops_ssh_list_dir',
      description:
        '浏览指定 SSH 主机的远程目录（只读）。不传 path 时列出登录用户 home 目录，返回目录层级与文件元数据。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          path: { type: 'string', description: '可选的绝对路径，例如 /var/log' }
        },
        required: ['connectionId'],
        additionalProperties: false
      },
      handler: guarded('ops_ssh_list_dir', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const path = optionalString(input, 'path')
        return listConnectionDir(connectionId, path)
      })
    },
    {
      name: 'ops_sftp_write',
      description:
        '向指定 SSH 主机 home 目录内写入文本文件（覆盖同名文件，内容最多 256 KB）。执行前会向用户请求审批并展示路径与内容预览；用户拒绝、超时或界面不可用时不会写入。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          remotePath: { type: 'string', description: 'home 内的绝对路径，例如 /home/ops/tmp/a.sh' },
          content: { type: 'string', description: '文件文本内容，最多 256 KB' }
        },
        required: ['connectionId', 'remotePath', 'content'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_sftp_write', async (input, markApproval) => {
        const connectionId = requiredString(input, 'connectionId')
        const remotePath = requiredString(input, 'remotePath')
        const content = optionalString(input, 'content') ?? ''
        if (content.length > 256 * 1024) throw new Error('文件内容最多 256 KB')

        const preview =
          content.length > 2000
            ? `${content.slice(0, 2000)}\n…（共 ${content.length} 个字符，已截断预览）`
            : content || '(空文件)'

        const approved = await options.requestApproval({
          title: `写入远程文件 ${remotePath}`,
          kind: 'edit',
          detail: preview
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝写入文件，已取消')

        return writeConnectionFile(connectionId, remotePath, content)
      })
    }
  ]
}
