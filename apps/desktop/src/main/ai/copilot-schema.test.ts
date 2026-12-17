import { describe, expect, it } from 'vitest'
import type { SqlObjectColumn, SqlObjectNamespace, SqlObjectTable } from '../../shared/api'
import {
  MAX_SCHEMA_CHARS,
  collectSchemaBlock,
  formatSchemaBlock,
  pickHintedTables,
  type SchemaSource
} from './copilot-schema'

const namespaces: SqlObjectNamespace[] = [
  { name: 'other', kind: 'database', isCurrent: false },
  { name: 'shop', kind: 'database', isCurrent: true }
]

const tables: SqlObjectTable[] = [
  { name: 'orders', type: 'table', comment: '订单' },
  { name: 'order_items', type: 'table', comment: '订单明细' },
  { name: 'users', type: 'table' }
]

function column(name: string, extra: Partial<SqlObjectColumn> = {}): SqlObjectColumn {
  return { name, type: 'int', nullable: false, primaryKey: false, ...extra }
}

describe('pickHintedTables', () => {
  it('按表名与注释匹配，忽略大小写', () => {
    const matched = pickHintedTables(tables, '统计 ORDERS 和 订单明细 的金额')
    expect(matched.map((item) => item.name)).toEqual(['orders', 'order_items'])
  })

  it('过短的表名与注释不参与匹配，避免误命中', () => {
    const short: SqlObjectTable[] = [
      { name: 't1', type: 'table' },
      { name: 'ab', type: 'table', comment: 'x' }
    ]
    expect(pickHintedTables(short, '查 t1 和 ab')).toEqual([])
  })

  it('空提示返回空数组', () => {
    expect(pickHintedTables(tables, '   ')).toEqual([])
  })
})

describe('formatSchemaBlock', () => {
  it('输出表清单、注释与字段明细', () => {
    const columns = new Map<string, SqlObjectColumn[]>([
      [
        'orders',
        [
          column('id', { primaryKey: true, comment: '订单编号' }),
          column('amount', { type: 'decimal(10,2)', comment: '订单金额' })
        ]
      ]
    ])
    const text = formatSchemaBlock({
      label: 'shop（MySQL）',
      tables,
      total: 3,
      hinted: [tables[0]!],
      columns
    })

    expect(text).toContain('目标：shop（MySQL）')
    expect(text).toContain('共 3 个表/视图')
    expect(text).toContain('orders（订单）')
    expect(text).toContain('### orders（订单）')
    expect(text).toContain('id int PK NOT NULL 订单编号')
    expect(text).toContain('amount decimal(10,2) NOT NULL 订单金额')
  })

  it('超过上限时截断字段与文本', () => {
    const many = Array.from({ length: 70 }, (_, index) => column(`c${index}`))
    const text = formatSchemaBlock({
      label: 'shop（MySQL）',
      tables,
      total: 3,
      hinted: [tables[0]!],
      columns: new Map([['orders', many]])
    })
    expect(text).toContain('其余 10 个字段未展示')
    expect(text.length).toBeLessThanOrEqual(MAX_SCHEMA_CHARS + 20)
  })
})

describe('collectSchemaBlock', () => {
  function source(overrides: Partial<SchemaSource> = {}): SchemaSource {
    return {
      namespaces: async () => namespaces,
      tables: async (namespace) => {
        expect(namespace).toBe('shop')
        return tables
      },
      columns: async (_namespace, table) => [column('id', { primaryKey: true, comment: `${table} 主键` })],
      ...overrides
    }
  }

  it('优先使用当前库，并只展开被提到的表', async () => {
    const text = await collectSchemaBlock(source(), 'shop（MySQL）', '看一下 order_items')
    expect(text).toContain('### order_items（订单明细）')
    expect(text).toContain('order_items 主键')
    expect(text).not.toContain('### users')
  })

  it('单表字段读取失败时保留其他结果', async () => {
    const failing = source({
      columns: async (_namespace, table) => {
        if (table === 'orders') throw new Error('权限不足')
        return [column('id', { primaryKey: true })]
      }
    })
    const text = await collectSchemaBlock(failing, 'shop（MySQL）', 'orders 与 users')
    expect(text).toContain('order_items')
    expect(text).not.toContain('### orders')
    expect(text).toContain('### users')
  })

  it('没有可用命名空间或表时返回 null', async () => {
    expect(await collectSchemaBlock(source({ namespaces: async () => [] }), 'x', 'q')).toBeNull()
    expect(await collectSchemaBlock(source({ tables: async () => [] }), 'x', 'q')).toBeNull()
  })
})
