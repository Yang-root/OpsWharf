import { describe, expect, it } from 'vitest'
import type { SqlObjectColumn, SqlObjectNamespace, SqlObjectTable } from '../../shared/api'
import {
  schemaRelations,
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

  it('支持去表名前缀与注释后缀的核心词匹配', () => {
    const extra: SqlObjectTable[] = [
      { name: 't_user', type: 'table', comment: '用户表' },
      { name: 'tb_device', type: 'table' },
      { name: 't1', type: 'table' }
    ]
    expect(pickHintedTables(extra, '帮我写个用户列表查询').map((item) => item.name)).toEqual(['t_user'])
    expect(pickHintedTables(extra, '查看 device 状态').map((item) => item.name)).toEqual(['tb_device'])
    expect(pickHintedTables(extra, '查 t1')).toEqual([])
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
    expect(text).toContain('已加载字段明细的表：orders；其他表仅有表名')
    expect(text).toContain('禁止按表名或常见框架猜测字段')
  })

  it('没有字段明细时明确标注仅表名并禁止猜测', () => {
    const text = formatSchemaBlock({
      label: 'shop（MySQL）',
      tables,
      total: 3,
      hinted: [],
      columns: new Map()
    })
    expect(text).toContain('未加载任何表的字段明细（当前仅有表名）')
    expect(text).toContain('写 SQL 前必须先查询表结构')
    expect(text).not.toContain('###')
  })

  it('字段读取失败时列出失败表并提示禁止猜测', () => {
    const text = formatSchemaBlock({
      label: 'shop（MySQL）',
      tables,
      total: 3,
      hinted: [tables[0]!, tables[2]!],
      columns: new Map([['users', [column('id', { primaryKey: true })]]])
    })
    expect(text).toContain('已加载字段明细的表：users')
    expect(text).toContain('以下表字段读取失败或为空，禁止猜测字段（需先查询表结构）：orders')
    expect(text).not.toContain('### orders')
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

it('用业务词找真实候选表，在较长结构中保留多表字段名', async()=>{
  const fields = Array.from({length:55},(_,i)=>column('field_'+i,{comment:'x'.repeat(120)}))
  const text=await collectSchemaBlock({
    namespaces:async()=>namespaces,
    tables:async()=>['t_user','t_ad_order','t_other'].map(name=>({name,type:'table'})),
    columns:async(_,name)=>name==='t_user'?[column('company_name'),...fields]:[column('user_id'),column('amount')]
  },'demo','查询青松测试公司的订单信息\nSHOW COLUMNS FROM t_user')
  expect(text).toContain('company_name')
  expect(text).toContain('### t_ad_order')
  expect(text).toContain('user_id、amount')
  expect(text).not.toContain('### t_other')
})

it('只采用可核对的外键和明确的字段注释，忽略猜测或不存在的目标',()=>{
  expect(schemaRelations(new Map([
    ['users',[column('id')]],
    ['orders',[
      column('user_id'),column('owner',{comment:'关联 users.id'}),
      column('staff',{references:{table:'users',column:'id'}}),
      column('other',{comment:'可能关联 users.id'}),column('bad',{comment:'关联 users.missing'})
    ]]
  ]))).toEqual(['orders.owner=users.id','orders.staff=users.id'])
})
