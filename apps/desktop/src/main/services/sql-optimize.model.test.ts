import { describe, expect, it } from 'vitest'
import type { SqlOptimizationReport } from '../../shared/api'
import {
  assertExplainableSql,
  buildComparison,
  buildSuggestions,
  extractColumnCandidates,
  parseMysqlExplain,
  parsePostgresExplain,
  pickColumnsForNode
} from './sql-optimize.model'

function report(patch: Partial<SqlOptimizationReport> = {}): SqlOptimizationReport {
  return {
    dialect: 'mysql',
    sql: 'SELECT 1',
    nodes: [],
    warnings: [],
    totalCost: null,
    totalRows: null,
    rawPlan: '{}',
    durationMs: 10,
    suggestions: [],
    ...patch
  }
}

const MYSQL_RAW = JSON.stringify({
  query_block: {
    select_id: 1,
    cost_info: { query_cost: '1234.56' },
    ordering_operation: {
      using_filesort: true,
      table: {
        table_name: 'orders',
        access_type: 'ALL',
        key: null,
        rows_examined_per_scan: 120000,
        filtered: '10.00',
        cost_info: { read_cost: '500.00', prefix_cost: '600.00' },
        attached_condition: "(status = 'paid')"
      }
    }
  }
})

const POSTGRES_RAW = JSON.stringify([
  {
    Plan: {
      'Node Type': 'Sort',
      'Total Cost': 900.5,
      'Plan Rows': 100,
      'Sort Key': ['u.created_at'],
      Plans: [
        {
          'Node Type': 'Nested Loop',
          'Total Cost': 800,
          'Plan Rows': 100,
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Relation Name': 'users',
              Alias: 'u',
              'Total Cost': 500,
              'Plan Rows': 10000,
              Filter: '(u.status = 1)'
            },
            {
              'Node Type': 'Index Scan',
              'Relation Name': 'orders',
              Alias: 'o',
              'Total Cost': 300,
              'Plan Rows': 50,
              'Index Name': 'idx_orders_user'
            }
          ]
        }
      ]
    },
    'Planning Time': 1
  }
])

describe('SQL 优化输入守卫', () => {
  it('接受单条 SELECT 并去掉结尾分号', () => {
    expect(assertExplainableSql('SELECT 1;')).toBe('SELECT 1')
  })

  it('拒绝写语句、SHOW、EXPLAIN 与多语句', () => {
    expect(() => assertExplainableSql('DELETE FROM users')).toThrow('只允许执行')
    expect(() => assertExplainableSql('SHOW TABLES')).toThrow('仅支持单条 SELECT')
    expect(() => assertExplainableSql('EXPLAIN SELECT 1')).toThrow('仅支持单条 SELECT')
    expect(() => assertExplainableSql('EXPLAIN ANALYZE SELECT 1')).toThrow('仅支持单条 SELECT')
    expect(() => assertExplainableSql('SELECT 1; SELECT 2')).toThrow('只允许执行单条语句')
  })

  it('拒绝 FOR UPDATE 与 INTO OUTFILE', () => {
    expect(() => assertExplainableSql('SELECT * FROM users FOR UPDATE')).toThrow('FOR UPDATE')
    expect(() => assertExplainableSql("SELECT * INTO OUTFILE '/tmp/a' FROM users")).toThrow(
      'INTO OUTFILE'
    )
  })
})

describe('MySQL EXPLAIN 解析', () => {
  const parsed = parseMysqlExplain(MYSQL_RAW)

  it('归一化表节点与成本', () => {
    expect(parsed.nodes).toHaveLength(1)
    const node = parsed.nodes[0]
    expect(node.table).toBe('orders')
    expect(node.accessKind).toBe('fullScan')
    expect(node.rows).toBe(120000)
    expect(node.filteredPercent).toBe(10)
    expect(node.cost).toBe(600)
    expect(node.extra[0]).toContain('status')
    expect(parsed.totalCost).toBe(1234.56)
    expect(parsed.totalRows).toBe(120000)
  })

  it('识别 filesort 与全表扫描警告', () => {
    expect(parsed.warnings).toContain('Using filesort（文件排序）')
    expect(parsed.warnings).toContain('全表扫描：orders')
  })

  it('生成索引建议与可复制 DDL', () => {
    const suggestions = buildSuggestions({
      dialect: 'mysql',
      sql: "SELECT * FROM orders WHERE status = 'paid' ORDER BY created_at DESC",
      nodes: parsed.nodes,
      warnings: parsed.warnings
    })
    const fullScan = suggestions.find((item) => item.title === '全表扫描：orders')
    expect(fullScan?.severity).toBe('critical')
    expect(fullScan?.columns).toEqual(['status', 'created_at'])
    expect(fullScan?.ddl).toContain('ALTER TABLE `orders` ADD INDEX')
    expect(fullScan?.ddl).toContain('`status`, `created_at`')
    expect(suggestions.some((item) => item.title.includes('filesort'))).toBe(true)
  })

  it('JSON 无法解析时给出可读错误', () => {
    expect(() => parseMysqlExplain('not-json')).toThrow('返回格式无法解析')
  })
})

describe('PostgreSQL EXPLAIN 解析', () => {
  const parsed = parsePostgresExplain(POSTGRES_RAW)

  it('解析表节点、操作节点与排序警告', () => {
    const tables = parsed.nodes.filter((node) => node.kind === 'table')
    expect(tables.map((node) => node.table)).toEqual(['users', 'orders'])
    expect(parsed.nodes.some((node) => node.kind === 'operation' && node.table === 'Sort')).toBe(
      true
    )
    expect(parsed.totalCost).toBe(900.5)
    expect(parsed.totalRows).toBe(10050)
    expect(parsed.warnings).toContain('全表扫描：users')
    expect(parsed.warnings).toContain('存在排序节点（Sort）')
    expect(tables[1].key).toBe('idx_orders_user')
  })

  it('按表别名挑选候选列并生成 PG DDL', () => {
    const sql =
      'SELECT u.id FROM users u JOIN orders o ON o.user_id = u.id WHERE u.status = 1 ORDER BY u.created_at DESC'
    const candidates = extractColumnCandidates(sql)
    const users = parsed.nodes.find((node) => node.table === 'users')
    expect(users).toBeTruthy()
    expect(pickColumnsForNode(candidates, users!)).toEqual(['status', 'id', 'created_at'])

    const suggestions = buildSuggestions({
      dialect: 'postgres',
      sql,
      nodes: parsed.nodes,
      warnings: parsed.warnings
    })
    const fullScan = suggestions.find((item) => item.title === '全表扫描：users')
    expect(fullScan?.ddl).toContain('CREATE INDEX idx_users_status_id_created_at ON "users"')
    expect(suggestions.some((item) => item.title === '存在排序节点（Sort）')).toBe(true)
  })

  it('缺少计划时给出可读错误', () => {
    expect(() => parsePostgresExplain('{}')).toThrow('未返回执行计划')
  })
})

describe('候选列提取', () => {
  it('覆盖 WHERE / JOIN ON / ORDER BY 并忽略函数与字面量', () => {
    const candidates = extractColumnCandidates(
      "SELECT * FROM users u JOIN orders o ON o.user_id = u.id WHERE DATE(u.created_at) = '2026-01-01' AND u.status IN ('a', 'b') ORDER BY u.created_at DESC, id"
    )
    const names = candidates.map((item) => item.column)
    expect(names).toContain('user_id')
    expect(names).toContain('id')
    expect(names).toContain('status')
    expect(names).toContain('created_at')
    expect(names).not.toContain('DATE')
    expect(names).not.toContain('a')
  })

  it('无候选列时建议不生成 DDL', () => {
    const suggestions = buildSuggestions({
      dialect: 'mysql',
      sql: 'SELECT * FROM orders',
      nodes: [
        {
          kind: 'table',
          table: 'orders',
          alias: null,
          accessType: 'ALL',
          accessKind: 'fullScan',
          key: null,
          rows: 500,
          filteredPercent: null,
          cost: null,
          extra: []
        }
      ],
      warnings: []
    })
    expect(suggestions[0].ddl).toBeUndefined()
    expect(suggestions[0].detail).toContain('未能从 SQL 中安全提取候选列')
  })

  it('表名或列名不安全时不生成 DDL', () => {
    const suggestions = buildSuggestions({
      dialect: 'mysql',
      sql: 'SELECT * FROM `bad table` WHERE status = 1',
      nodes: [
        {
          kind: 'table',
          table: 'bad table',
          alias: null,
          accessType: 'ALL',
          accessKind: 'fullScan',
          key: null,
          rows: 10,
          filteredPercent: null,
          cost: null,
          extra: []
        }
      ],
      warnings: []
    })
    expect(suggestions[0].ddl).toBeUndefined()
  })
})

describe('计划对比', () => {
  it('成本明显下降时判断为更好', () => {
    const compare = buildComparison(
      report({ totalCost: 1000, totalRows: 10000, warnings: ['全表扫描：orders'] }),
      report({ totalCost: 500, totalRows: 4000 })
    )
    expect(compare.verdict).toBe('better')
    expect(compare.costDeltaPercent).toBe(-50)
    expect(compare.rowsDeltaPercent).toBe(-60)
    expect(compare.summary).toContain('候选计划更好')
    expect(compare.summary).toContain('下降 50%')
  })

  it('成本明显上升时判断为更差', () => {
    const compare = buildComparison(
      report({ totalCost: 100 }),
      report({ totalCost: 150 })
    )
    expect(compare.verdict).toBe('worse')
    expect(compare.summary).toContain('上升 50%')
  })

  it('变化在阈值内判断为接近', () => {
    const compare = buildComparison(
      report({ totalCost: 100 }),
      report({ totalCost: 105 })
    )
    expect(compare.verdict).toBe('similar')
  })

  it('成本缺失时退回扫描行数', () => {
    const compare = buildComparison(
      report({ totalRows: 1000 }),
      report({ totalRows: 500 })
    )
    expect(compare.verdict).toBe('better')
    expect(compare.costDeltaPercent).toBeNull()
  })

  it('成本与行数都缺失时无法比较', () => {
    const compare = buildComparison(report(), report())
    expect(compare.verdict).toBe('unknown')
    expect(compare.summary).toContain('无法比较')
  })
})
