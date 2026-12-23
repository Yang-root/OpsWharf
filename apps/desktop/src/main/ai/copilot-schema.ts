import type { SqlObjectColumn, SqlObjectNamespace, SqlObjectTable } from '../../shared/api'
import {
  listSqlObjectColumns,
  listSqlObjectNamespaces,
  listSqlObjectTables
} from '../services/sql-objects.service'

/** 注入 Prompt 的结构文本上限，避免挤占 SQL 与问题本身。 */
export const MAX_SCHEMA_CHARS = 3200
/** 表清单最多展示的行数，超出只提示总数。 */
export const MAX_TABLE_LINES = 40
/** 明细字段的表数量上限，按问题里提到的表优先。 */
export const MAX_COLUMN_TABLES = 5
/** 单表字段上限。 */
export const MAX_COLUMNS_PER_TABLE = 60
const CACHE_TTL_MS = 5 * 60 * 1000

interface CacheEntry<T> {
  at: number
  value: T
}

const tableCache = new Map<string, CacheEntry<SqlObjectTable[]>>()
const columnCache = new Map<string, CacheEntry<SqlObjectColumn[]>>()

/** 清空结构缓存：连接变更或测试隔离时调用。 */
export function clearSchemaCache(): void {
  tableCache.clear()
  columnCache.clear()
}

function cached<T>(entry: CacheEntry<T> | undefined, now: number): entry is CacheEntry<T> {
  return Boolean(entry) && now - (entry as CacheEntry<T>).at < CACHE_TTL_MS
}

function stripTableNamePrefix(name: string): string {
  return name.replace(/^(?:tbl_|tb_|t_)/i, '')
}

function stripTableCommentSuffix(comment: string): string {
  return comment.replace(/(?:列表|数据|记录|信息|表)$/u, '')
}

/**
 * 从自然语言与编辑器 SQL 中挑出被提到的表。
 * 只做确定性子串匹配：表名至少 3 个字符，注释至少 2 个字符，避免误命中。
 * 支持去除表名前缀（t_/tb_/tbl_）与注释后缀（表/信息/记录/数据/列表）后的核心词匹配。
 */
export function pickHintedTables(
  tables: readonly SqlObjectTable[],
  hint: string
): SqlObjectTable[] {
  const text = hint.toLowerCase()
  if (!text.trim()) return []
  const direct = tables.filter((table) => {
    const name = table.name.toLowerCase()
    if (name.length >= 3 && text.includes(name)) return true
    const shortName = stripTableNamePrefix(table.name).toLowerCase()
    if (shortName !== name && shortName.length >= 3 && text.includes(shortName)) return true
    const comment = (table.comment ?? '').trim().toLowerCase()
    if (comment.length >= 2 && text.includes(comment)) return true
    const shortComment = stripTableCommentSuffix(comment)
    return shortComment.length >= 2 && shortComment !== comment && text.includes(shortComment)
  })
  // These terms select metadata to inspect, never identifiers to invent in SQL.
  const concepts: [RegExp, RegExp][] = [
    [/订单/, /(?:^|_)orders?(?:_|$)/i],
    [/用户|客户|公司/, /(?:^|_)(?:users?|customers?)(?:_|$)/i],
    [/公司|企业/, /(?:^|_)(?:companies|company|enterprise)(?:_|$)/i],
    [/广告/, /(?:^|_)(?:ads?|advertisers?)(?:_|$)/i],
    [/商品|产品/, /(?:^|_)(?:goods|products?)(?:_|$)/i]
  ]
  const relevant = concepts.filter(([term]) => term.test(text))
  const matches = relevant.map(([,pattern]) => tables.filter(table => pattern.test(table.name))
    .sort((a,b) => a.name.length - b.name.length))
  const explicit = direct.filter(table => text.includes(table.name.toLowerCase()))
  return [...new Set([...explicit,...matches.flatMap(list => list.slice(0,1)),...direct,...matches.flat()])]
}

function tableLabel(table: SqlObjectTable): string {
  const comment = (table.comment ?? '').trim()
  const suffix = table.type === 'view' ? '视图' : comment
  return suffix ? `${table.name}（${suffix}）` : table.name
}

/** Evidence is collected from catalog columns, never from model output. */
export function schemaRelations(columns: ReadonlyMap<string, readonly SqlObjectColumn[]>): string[] {
  const links = new Set<string>()
  for (const [table, fields] of columns) for (const field of fields) {
    const documented = field.comment?.trim().match(/^(?:关联|外键|引用|references)\s*[:：]?\s*(\w+)\.(\w+)[。.]?$/i)
    const target = field.references ?? (documented && {table:documented[1],column:documented[2]})
    if (target && columns.get(target.table)?.some(item => item.name === target.column)) {
      links.add(table + '.' + field.name + '=' + target.table + '.' + target.column)
    }
  }
  return [...links]
}

function columnLine(column: SqlObjectColumn): string {
  const parts = [column.name, column.type]
  if (column.primaryKey) parts.push('PK')
  if (!column.nullable) parts.push('NOT NULL')
  const comment = (column.comment ?? '').trim()
  if (comment) parts.push(comment)
  return `- ${parts.filter(Boolean).join(' ')}`
}

function truncateSchema(text: string): string {
  if (text.length <= MAX_SCHEMA_CHARS) return text
  return `${text.slice(0, MAX_SCHEMA_CHARS)}\n- （结构已截断）`
}

/**
 * 生成注入 Prompt 的结构段。
 * 输入已经过筛选与截断，确保不包含业务数据行，只有元数据。
 */
export function formatSchemaBlock(input: {
  label: string
  tables: readonly SqlObjectTable[]
  total: number
  hinted: readonly SqlObjectTable[]
  columns: ReadonlyMap<string, readonly SqlObjectColumn[]>
}): string {
  const lines = [
    '## 数据库结构（只读探测，可能不完整）',
    `- 目标：${input.label}`,
    `- 共 ${input.total} 个表/视图；字段来自系统目录，权限不足时可能缺项`
  ]
  const listed = input.tables.slice(0, MAX_TABLE_LINES).map(tableLabel)
  // Reserve room for the actual columns, even with verbose table comments.
  while (listed.length > 1 && listed.join('、').length > 650) listed.pop()
  if (listed.length) lines.push(`- 表：${listed.join('、')}`)
  if (input.total > listed.length) lines.push(`- 其余 ${input.total - listed.length} 个表未展示`)

  const loaded: string[] = []
  const failed: string[] = []
  const loadedTables: Array<{ table: SqlObjectTable; columns: readonly SqlObjectColumn[] }> = []
  for (const table of input.hinted) {
    const columns = input.columns.get(table.name)
    if (!columns?.length) {
      failed.push(table.name)
      continue
    }
    loaded.push(table.name)
    loadedTables.push({ table, columns })
  }
  // 先写字段可用性提示，避免列明细过多被截断时丢掉防猜约束
  if (loaded.length > 0) {
    lines.push(
      `- 已加载字段明细的表：${loaded.join('、')}；其他表仅有表名。写其他表的 SQL 前必须先查询表结构，禁止按表名或常见框架猜测字段。`
    )
  } else {
    lines.push('- 未加载任何表的字段明细（当前仅有表名）。写 SQL 前必须先查询表结构，禁止按表名或常见框架猜测字段。')
  }
  if (failed.length > 0) {
    lines.push(`- 以下表字段读取失败或为空，禁止猜测字段（需先查询表结构）：${failed.join('、')}`)
  }
  const links = schemaRelations(input.columns)
  if (loadedTables.length > 1) lines.push(links.length
    ? '可核对的关联 ' + links.join('、').slice(0,420)
    : '未获得外键或明确关联说明。涉及多表时先询问关联字段，不得默认 user_id 对应 id。')
  for (const { table, columns } of loadedTables) {
    lines.push(`### ${tableLabel(table)}`)
    // Put a compact list for every candidate before the optional type and comment details.
    const names = columns.slice(0, MAX_COLUMNS_PER_TABLE).map(column => column.name)
    const limit = Math.floor(1400 / loadedTables.length)
    while (names.length && names.join('、').length > limit) names.pop()
    lines.push('字段 ' + names.join('、') + (names.length < columns.length ? '（部分字段未展示）' : ''))
  }
  for (const { table, columns } of loadedTables) {
    lines.push('字段说明 ' + table.name)
    for (const column of columns.slice(0, MAX_COLUMNS_PER_TABLE)) lines.push(columnLine(column))
    if (columns.length > MAX_COLUMNS_PER_TABLE) {
      lines.push(`- （其余 ${columns.length - MAX_COLUMNS_PER_TABLE} 个字段未展示）`)
    }
  }

  return truncateSchema(lines.join('\n'))
}

export interface SchemaSource {
  namespaces: () => Promise<SqlObjectNamespace[]>
  tables: (namespace: string) => Promise<SqlObjectTable[]>
  columns: (namespace: string, table: string) => Promise<SqlObjectColumn[]>
}

/** 从任意结构来源收集 Prompt 段；单表字段读取失败不影响其他表。 */
export async function collectSchemaBlock(
  source: SchemaSource,
  label: string,
  hint: string,
  onRelations?: (links:string[]) => void
): Promise<string | null> {
  const namespaces = await source.namespaces()
  const current = namespaces.find((item) => item.isCurrent) ?? namespaces[0]
  if (!current) return null

  const tables = await source.tables(current.name)
  if (!tables.length) return null

  const hinted = pickHintedTables(tables, hint).slice(0, MAX_COLUMN_TABLES)
  const columns = new Map<string, readonly SqlObjectColumn[]>()
  for (const table of hinted) {
    try {
      columns.set(table.name, await source.columns(current.name, table.name))
    } catch {
      // 权限不足或并发失败时保留表名，字段交由模型显式询问
    }
  }

  onRelations?.(schemaRelations(columns))
  return formatSchemaBlock({ label, tables, total: tables.length, hinted, columns })
}

/**
 * 为当前 SQL 连接构建结构段。
 * 失败时返回 null：结构是增强信息，不应阻断 Copilot 本身。
 */
export async function buildCopilotSchema(
  connectionId: string,
  label: string,
  hint: string,
  refresh = false,
  onRelations?: (links:string[]) => void
): Promise<string | null> {
  const now = Date.now()
  const source: SchemaSource = {
    namespaces: () => listSqlObjectNamespaces({ connectionId }),
    tables: async (namespace) => {
      const key = `${connectionId}|${namespace}`
      const hit = tableCache.get(key)
      if (!refresh && cached(hit, now)) return hit.value
      const value = await listSqlObjectTables({ connectionId, namespace })
      tableCache.set(key, { at: now, value })
      return value
    },
    columns: async (namespace, table) => {
      const key = `${connectionId}|${namespace}|${table}`
      const hit = columnCache.get(key)
      if (!refresh && cached(hit, now)) return hit.value
      const value = await listSqlObjectColumns({ connectionId, namespace, table })
      columnCache.set(key, { at: now, value })
      return value
    }
  }

  try {
    return await collectSchemaBlock(source, label, hint, onRelations)
  } catch {
    return null
  }
}
