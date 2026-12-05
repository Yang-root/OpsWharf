import type {
  SqlOptimizationCompare,
  SqlOptimizationReport,
  SqlOptimizationSuggestion,
  SqlOptimizeDialect,
  SqlPlanAccessKind,
  SqlPlanNode
} from '../../shared/api'
import { assertReadOnlySql, stripSqlComments } from './sql-guard'
import type { SqlDialect } from './sql-lexer'

export const MAX_RAW_PLAN_CHARS = 20_000

export interface ParsedExplainPlan {
  nodes: SqlPlanNode[]
  warnings: string[]
  totalCost: number | null
  totalRows: number | null
}

export interface SqlColumnCandidate {
  qualifier: string | null
  column: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function truncate(value: string, max = 200): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)]
}

/**
 * 优化只接受单条 SELECT：先走既有只读守卫，再要求首关键字是 SELECT。
 * 因此 EXPLAIN ANALYZE、EXPLAIN DELETE、SHOW、DESC 与多语句都会被拒绝。
 */
export function assertExplainableSql(sql: string, dialect: SqlDialect = 'mysql'): string {
  const statement = assertReadOnlySql(sql, dialect)
  if (!/^select\b/i.test(statement)) {
    throw new Error('SQL 优化仅支持单条 SELECT 语句')
  }
  return statement
}

function mysqlAccessKind(accessType: string): SqlPlanAccessKind {
  const type = accessType.toUpperCase()
  if (type === 'ALL') return 'fullScan'
  if (type === 'INDEX') return 'fullIndex'
  if (
    ['RANGE', 'REF', 'EQ_REF', 'CONST', 'SYSTEM', 'INDEX_MERGE', 'FULLTEXT', 'REF_OR_NULL'].includes(
      type
    )
  ) {
    return 'index'
  }
  return 'other'
}

function pgAccessKind(nodeType: string): SqlPlanAccessKind {
  if (nodeType === 'Seq Scan') return 'fullScan'
  if (
    ['Index Scan', 'Index Only Scan', 'Bitmap Index Scan', 'Bitmap Heap Scan', 'Tid Scan'].includes(
      nodeType
    )
  ) {
    return 'index'
  }
  return 'other'
}

function mysqlNode(raw: Record<string, unknown>): SqlPlanNode {
  const accessType = typeof raw.access_type === 'string' ? raw.access_type : 'unknown'
  const costInfo = isRecord(raw.cost_info) ? raw.cost_info : null
  const extra: string[] = []

  if (typeof raw.attached_condition === 'string' && raw.attached_condition.trim()) {
    extra.push(`条件：${truncate(raw.attached_condition)}`)
  }
  if (raw.using_index === true) extra.push('Using index')
  if (raw.using_join_buffer !== undefined && raw.using_join_buffer !== false) {
    extra.push(`Using join buffer (${String(raw.using_join_buffer)})`)
  }
  if (raw.using_index_for_group_by === true) extra.push('Using index for group-by')

  return {
    kind: 'table',
    table: typeof raw.table_name === 'string' ? raw.table_name : 'unknown',
    alias: null,
    accessType,
    accessKind: mysqlAccessKind(accessType),
    key: typeof raw.key === 'string' && raw.key.trim() !== '' ? raw.key : null,
    rows: toNumber(raw.rows_examined_per_scan) ?? toNumber(raw.rows),
    filteredPercent: toNumber(raw.filtered),
    cost: toNumber(costInfo?.prefix_cost) ?? toNumber(costInfo?.read_cost),
    extra
  }
}

interface MysqlWalkState {
  nodes: SqlPlanNode[]
  warnings: Set<string>
}

function walkMysql(value: unknown, state: MysqlWalkState): void {
  if (Array.isArray(value)) {
    for (const child of value) walkMysql(child, state)
    return
  }
  if (!isRecord(value)) return

  if (typeof value.table_name === 'string') {
    state.nodes.push(mysqlNode(value))
  }
  if (value.using_filesort === true) state.warnings.add('Using filesort（文件排序）')
  if (value.using_temporary_table === true) state.warnings.add('Using temporary（临时表）')

  for (const child of Object.values(value)) walkMysql(child, state)
}

export function parseMysqlExplain(raw: string): ParsedExplainPlan {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('MySQL EXPLAIN 返回格式无法解析')
  }

  const root =
    isRecord(parsed) && isRecord(parsed.query_block) ? parsed.query_block : parsed
  if (!isRecord(root)) throw new Error('MySQL EXPLAIN 未返回执行计划')

  const state: MysqlWalkState = { nodes: [], warnings: new Set<string>() }
  walkMysql(root, state)

  const costInfo = isRecord(root.cost_info) ? root.cost_info : null
  const totalRows =
    state.nodes.length > 0
      ? state.nodes.reduce((sum, node) => sum + (node.rows ?? 0), 0)
      : null
  const warnings = [...state.warnings]
  for (const node of state.nodes) {
    if (node.accessKind === 'fullScan') warnings.push(`全表扫描：${node.table}`)
  }

  return {
    nodes: state.nodes,
    warnings: dedupe(warnings),
    totalCost: toNumber(costInfo?.query_cost),
    totalRows
  }
}

const PG_OPERATION_TYPES = new Set([
  'Nested Loop',
  'Hash Join',
  'Merge Join',
  'Sort',
  'Aggregate',
  'GroupAggregate',
  'HashAggregate',
  'Gather',
  'Gather Merge',
  'Append',
  'Unique',
  'WindowAgg',
  'Materialize',
  'Limit'
])

function pgExtra(raw: Record<string, unknown>): string[] {
  const extra: string[] = []
  const pushText = (label: string, value: unknown): void => {
    if (typeof value === 'string' && value.trim()) extra.push(`${label}：${truncate(value)}`)
  }

  pushText('Filter', raw.Filter)
  pushText('Index Cond', raw['Index Cond'])
  pushText('Recheck Cond', raw['Recheck Cond'])
  pushText('Join Type', raw['Join Type'])
  pushText('Hash Cond', raw['Hash Cond'])
  pushText('Merge Cond', raw['Merge Cond'])

  for (const key of ['Sort Key', 'Group Key']) {
    const value = raw[key]
    if (Array.isArray(value) && value.length > 0) {
      extra.push(`${key}：${truncate(value.map(String).join(', '))}`)
    }
  }
  if (raw['Parallel Aware'] === true) extra.push('Parallel Aware')

  return extra.slice(0, 3)
}

function pgNode(raw: Record<string, unknown>, kind: 'table' | 'operation'): SqlPlanNode {
  const nodeType = typeof raw['Node Type'] === 'string' ? raw['Node Type'] : 'Unknown'
  return {
    kind,
    table: kind === 'table' ? String(raw['Relation Name'] ?? 'unknown') : nodeType,
    alias: kind === 'table' && typeof raw.Alias === 'string' ? raw.Alias : null,
    accessType: nodeType,
    accessKind: kind === 'table' ? pgAccessKind(nodeType) : 'other',
    key: typeof raw['Index Name'] === 'string' ? raw['Index Name'] : null,
    rows: toNumber(raw['Plan Rows']),
    filteredPercent: null,
    cost: toNumber(raw['Total Cost']),
    extra: pgExtra(raw)
  }
}

interface PostgresWalkState {
  nodes: SqlPlanNode[]
  warnings: Set<string>
}

function walkPostgres(value: unknown, state: PostgresWalkState): void {
  if (!isRecord(value)) return

  const nodeType = typeof value['Node Type'] === 'string' ? value['Node Type'] : null
  if (nodeType) {
    if (nodeType === 'Seq Scan' && typeof value['Relation Name'] === 'string') {
      state.warnings.add(`全表扫描：${value['Relation Name']}`)
    }
    if (nodeType === 'Sort') state.warnings.add('存在排序节点（Sort）')

    if (typeof value['Relation Name'] === 'string') {
      state.nodes.push(pgNode(value, 'table'))
    } else if (PG_OPERATION_TYPES.has(nodeType)) {
      state.nodes.push(pgNode(value, 'operation'))
    }
  }

  const plans = value.Plans
  if (Array.isArray(plans)) {
    for (const child of plans) walkPostgres(child, state)
  }
}

export function parsePostgresExplain(raw: string): ParsedExplainPlan {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('PostgreSQL EXPLAIN 返回格式无法解析')
  }

  let plan: unknown = null
  if (Array.isArray(parsed)) {
    plan = isRecord(parsed[0]) ? parsed[0].Plan : null
  } else if (isRecord(parsed)) {
    plan = parsed.Plan
  }
  if (!isRecord(plan)) throw new Error('PostgreSQL EXPLAIN 未返回执行计划')

  const state: PostgresWalkState = { nodes: [], warnings: new Set<string>() }
  walkPostgres(plan, state)

  const tableNodes = state.nodes.filter((node) => node.kind === 'table')
  return {
    nodes: state.nodes,
    warnings: [...state.warnings],
    totalCost: toNumber(plan['Total Cost']),
    totalRows:
      tableNodes.length > 0
        ? tableNodes.reduce((sum, node) => sum + (node.rows ?? 0), 0)
        : null
  }
}

export function parseExplainPlan(
  raw: string,
  dialect: SqlOptimizeDialect
): ParsedExplainPlan {
  return dialect === 'mysql' ? parseMysqlExplain(raw) : parsePostgresExplain(raw)
}

const SQL_KEYWORDS = new Set([
  'select',
  'from',
  'where',
  'and',
  'or',
  'not',
  'null',
  'true',
  'false',
  'in',
  'is',
  'like',
  'between',
  'exists',
  'case',
  'when',
  'then',
  'else',
  'end',
  'as',
  'on',
  'using',
  'join',
  'left',
  'right',
  'inner',
  'outer',
  'full',
  'cross',
  'group',
  'order',
  'by',
  'having',
  'limit',
  'offset',
  'asc',
  'desc',
  'nulls',
  'first',
  'last',
  'distinct',
  'union',
  'all',
  'interval',
  'current_date',
  'current_time',
  'current_timestamp'
])

function normalizeIdentifier(token: string): SqlColumnCandidate | null {
  const cleaned = token.replace(/[`"]/g, '').trim()
  if (!/^[A-Za-z_][A-Za-z0-9_$]*(?:\.[A-Za-z_][A-Za-z0-9_$]*)?$/.test(cleaned)) return null

  const parts = cleaned.split('.')
  const column = parts[parts.length - 1]
  if (!column || SQL_KEYWORDS.has(column.toLowerCase())) return null
  return { qualifier: parts.length === 2 ? parts[0] : null, column }
}

interface SqlClause {
  kind: 'where' | 'on' | 'group' | 'order'
  text: string
}

function collectClauses(sql: string): SqlClause[] {
  const cleaned = stripSqlComments(sql).replace(/'(?:''|[^'])*'/g, ' ')
  const patterns: Array<{ kind: SqlClause['kind']; pattern: RegExp }> = [
    {
      kind: 'where',
      pattern:
        /\bwhere\b([\s\S]*?)(?=\bgroup\s+by\b|\border\s+by\b|\bhaving\b|\blimit\b|$)/gi
    },
    {
      kind: 'on',
      pattern:
        /\bon\b([\s\S]*?)(?=\b(?:inner|left|right|full|cross|straight_join)?\s*join\b|\bwhere\b|\bgroup\s+by\b|\border\s+by\b|\bhaving\b|\blimit\b|$)/gi
    },
    {
      kind: 'group',
      pattern: /\bgroup\s+by\b([\s\S]*?)(?=\border\s+by\b|\bhaving\b|\blimit\b|$)/gi
    },
    {
      kind: 'order',
      pattern: /\border\s+by\b([\s\S]*?)(?=\blimit\b|$)/gi
    }
  ]

  const clauses: SqlClause[] = []
  for (const { kind, pattern } of patterns) {
    for (const match of cleaned.matchAll(pattern)) {
      const text = match[1]?.trim()
      if (text) clauses.push({ kind, text })
    }
  }
  return clauses
}

function extractOperatorColumns(text: string): SqlColumnCandidate[] {
  const result: SqlColumnCandidate[] = []
  const left =
    /([A-Za-z_][A-Za-z0-9_$]*(?:\.[A-Za-z_][A-Za-z0-9_$]*)?)\s*(?:>=|<=|<>|!=|=|>|<|\bLIKE\b|\bIN\b|\bBETWEEN\b|\bIS\b)/gi
  for (const match of text.matchAll(left)) {
    const candidate = normalizeIdentifier(match[1])
    if (candidate) result.push(candidate)
  }

  const right =
    /(?:>=|<=|<>|!=|=|>|<)\s*([A-Za-z_][A-Za-z0-9_$]*(?:\.[A-Za-z_][A-Za-z0-9_$]*)?)/gi
  for (const match of text.matchAll(right)) {
    const candidate = normalizeIdentifier(match[1])
    if (candidate) result.push(candidate)
  }
  return result
}

function extractListColumns(text: string): SqlColumnCandidate[] {
  const result: SqlColumnCandidate[] = []
  for (const item of text.split(',')) {
    const token = item
      .trim()
      .replace(/\s+asc\b[\s\S]*$/i, '')
      .replace(/\s+desc\b[\s\S]*$/i, '')
      .replace(/\s+nulls\s+(?:first|last)\b[\s\S]*$/i, '')
      .split(/\s+/)[0]
    if (!token) continue
    const candidate = normalizeIdentifier(token)
    if (candidate) result.push(candidate)
  }
  return result
}

/** 从 WHERE / JOIN ON / ORDER BY / GROUP BY 提取候选索引列，只接受简单标识符。 */
export function extractColumnCandidates(sql: string): SqlColumnCandidate[] {
  const seen = new Set<string>()
  const result: SqlColumnCandidate[] = []

  const push = (candidate: SqlColumnCandidate): void => {
    const key = `${candidate.qualifier?.toLowerCase() ?? ''}.${candidate.column.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    result.push(candidate)
  }

  for (const clause of collectClauses(sql)) {
    const candidates =
      clause.kind === 'group' || clause.kind === 'order'
        ? extractListColumns(clause.text)
        : extractOperatorColumns(clause.text)
    for (const candidate of candidates) push(candidate)
    if (result.length >= 12) break
  }

  return result.slice(0, 12)
}

export function pickColumnsForNode(
  candidates: SqlColumnCandidate[],
  node: SqlPlanNode,
  allowAnyQualifier = false
): string[] {
  const allowed = new Set(
    [node.table, node.alias]
      .filter((item): item is string => typeof item === 'string' && item.length > 0)
      .map((item) => item.toLowerCase())
  )
  const result: string[] = []

  for (const candidate of candidates) {
    if (!allowAnyQualifier && candidate.qualifier && !allowed.has(candidate.qualifier.toLowerCase())) {
      continue
    }
    if (result.some((item) => item.toLowerCase() === candidate.column.toLowerCase())) continue
    result.push(candidate.column)
    if (result.length >= 3) break
  }
  return result
}

const SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]*$/

function buildIndexDdl(
  dialect: SqlOptimizeDialect,
  table: string,
  columns: string[]
): string | null {
  if (columns.length === 0) return null
  if (!SAFE_IDENTIFIER.test(table) || !columns.every((column) => SAFE_IDENTIFIER.test(column))) {
    return null
  }

  const name = `idx_${[table, ...columns].join('_')}`.slice(0, 60)
  if (dialect === 'mysql') {
    const quotedColumns = columns.map((column) => `\`${column}\``).join(', ')
    return `ALTER TABLE \`${table}\` ADD INDEX \`${name}\` (${quotedColumns});`
  }
  const quotedColumns = columns.map((column) => `"${column}"`).join(', ')
  return `CREATE INDEX ${name} ON "${table}" (${quotedColumns});`
}

interface SuggestionInput {
  dialect: SqlOptimizeDialect
  sql: string
  nodes: SqlPlanNode[]
  warnings: string[]
}

/** 基于计划节点与 SQL 条件生成确定性建议；不做任何执行。 */
export function buildSuggestions(input: SuggestionInput): SqlOptimizationSuggestion[] {
  const suggestions: SqlOptimizationSuggestion[] = []
  const seen = new Set<string>()
  const push = (suggestion: SqlOptimizationSuggestion): void => {
    if (seen.has(suggestion.title)) return
    seen.add(suggestion.title)
    suggestions.push(suggestion)
  }

  const candidates = extractColumnCandidates(input.sql)
  const tableNodes = input.nodes.filter((node) => node.kind === 'table')

  tableNodes.forEach((node, index) => {
    const rows = node.rows ?? 0

    if (node.accessKind === 'fullScan') {
      const columns = pickColumnsForNode(candidates, node, tableNodes.length === 1)
      const ddl = buildIndexDdl(input.dialect, node.table, columns)
      const detailParts = [
        `计划对「${node.table}」使用 ${node.accessType}${
          node.rows !== null ? `，预估扫描 ${node.rows} 行` : ''
        }。`
      ]
      detailParts.push(
        columns.length > 0
          ? `从 SQL 条件中提取到候选列：${columns.join('、')}；需结合实际选择性与现有索引确认。`
          : '未能从 SQL 中安全提取候选列，建议补充过滤条件或手动确认索引列。'
      )
      push({
        id: `fullScan:${node.table}:${index}`,
        kind: 'index',
        severity: rows >= 100_000 ? 'critical' : 'warning',
        title: `全表扫描：${node.table}`,
        detail: detailParts.join(''),
        table: node.table,
        ...(columns.length > 0 ? { columns } : {}),
        ...(ddl ? { ddl } : {})
      })
    } else if (node.accessKind === 'fullIndex') {
      push({
        id: `fullIndex:${node.table}:${index}`,
        kind: 'index',
        severity: 'info',
        title: `全索引扫描：${node.table}`,
        detail: `计划对「${node.table}」扫描整个索引${
          node.rows !== null ? `（预估 ${node.rows} 行）` : ''
        }。确认过滤列是否被索引覆盖，避免只扫描索引但仍读取大量行。`,
        table: node.table
      })
    }

    if (
      node.filteredPercent !== null &&
      node.filteredPercent < 10 &&
      rows >= 1_000 &&
      node.accessKind !== 'fullScan'
    ) {
      push({
        id: `lowFiltered:${node.table}:${index}`,
        kind: 'rewrite',
        severity: 'info',
        title: `过滤性偏低：${node.table}`,
        detail: `计划过滤比例为 ${node.filteredPercent}%，预估扫描 ${node.rows ?? '未知'} 行。检查条件列选择性或统计信息是否过期。`,
        table: node.table
      })
    }

    if (rows >= 100_000 && node.accessKind !== 'fullScan') {
      push({
        id: `largeScan:${node.table}:${index}`,
        kind: 'index',
        severity: 'warning',
        title: `预估扫描行数较大：${node.table}`,
        detail: `预估扫描 ${node.rows} 行。可缩小时间 / 状态范围，或补充与过滤、连接顺序一致的索引。`,
        table: node.table
      })
    }
  })

  if (input.warnings.some((warning) => /filesort/i.test(warning))) {
    push({
      id: 'filesort',
      kind: 'rewrite',
      severity: 'warning',
      title: '文件排序（Using filesort）',
      detail:
        'ORDER BY 未命中可用索引，或排序方向 / 多列顺序与索引不一致。可考虑按排序字段建立联合索引，或先缩小结果集再排序。'
    })
  }

  if (input.warnings.some((warning) => /temporary/i.test(warning))) {
    push({
      id: 'temporary',
      kind: 'rewrite',
      severity: 'warning',
      title: '临时表（Using temporary）',
      detail:
        'GROUP BY、DISTINCT 或 ORDER BY 可能产生临时表。可调整联合索引顺序、减少参与分组的数据量，或拆分查询后聚合。'
    })
  }

  if (input.dialect === 'postgres' && input.warnings.some((warning) => warning.includes('Sort'))) {
    push({
      id: 'sort-node',
      kind: 'rewrite',
      severity: 'warning',
      title: '存在排序节点（Sort）',
      detail:
        '计划包含独立的 Sort 节点，说明排序未直接由索引顺序满足。检查 ORDER BY 列与方向是否与现有索引一致。'
    })
  }

  if (suggestions.length === 0) {
    push({
      id: 'no-issue',
      kind: 'general',
      severity: 'info',
      title: '未发现明显的计划问题',
      detail:
        '当前计划未命中全表扫描、文件排序或临时表等规则。仍建议结合实际数据量与执行耗时复核。'
    })
  }

  return suggestions
}

function percentDelta(from: number | null, to: number | null): number | null {
  if (from === null || to === null || from === 0) return null
  return Math.round(((to - from) / from) * 1000) / 10
}

function formatDelta(value: number): string {
  if (value > 0) return `上升 ${value}%`
  if (value < 0) return `下降 ${Math.abs(value)}%`
  return '持平'
}

/** 比较两份计划；优先用总成本判断，成本不可用时退回扫描行数。 */
export function buildComparison(
  original: SqlOptimizationReport,
  candidate: SqlOptimizationReport
): SqlOptimizationCompare {
  const costDeltaPercent = percentDelta(original.totalCost, candidate.totalCost)
  const rowsDeltaPercent = percentDelta(original.totalRows, candidate.totalRows)
  const basis = costDeltaPercent ?? rowsDeltaPercent

  const verdict =
    basis === null
      ? 'unknown'
      : basis <= -10
        ? 'better'
        : basis >= 10
          ? 'worse'
          : 'similar'

  const direction =
    verdict === 'better'
      ? '候选计划更好'
      : verdict === 'worse'
        ? '候选计划更差'
        : verdict === 'similar'
          ? '候选计划与原始接近'
          : '无法比较计划成本'

  const parts = [direction]
  if (costDeltaPercent !== null) parts.push(`成本${formatDelta(costDeltaPercent)}`)
  if (rowsDeltaPercent !== null) parts.push(`预估扫描行数${formatDelta(rowsDeltaPercent)}`)
  parts.push(`警告 ${original.warnings.length} → ${candidate.warnings.length} 条`)

  return {
    original,
    candidate,
    costDeltaPercent,
    rowsDeltaPercent,
    verdict,
    summary: `${parts.join('，')}。`
  }
}
