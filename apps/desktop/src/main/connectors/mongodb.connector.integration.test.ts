import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  listMongoCollections,
  listMongoDatabases,
  listMongoIndexes,
  runMongoAggregate,
  runMongoCount,
  runMongoDistinct,
  runMongoFind,
  testMongoConnection,
  type MongoTarget
} from './mongodb.connector'

const uri = process.env.MONGODB_URI
const password = process.env.MONGODB_PASSWORD ?? null
const target: MongoTarget = { uri: uri ?? '', password }
const database = 'ops_connector_it'

describe.skipIf(!uri)('MongoDB 连接器集成', () => {
  let client: MongoClient

  beforeAll(async () => {
    client = new MongoClient(uri as string, { serverSelectionTimeoutMS: 5000 })
    await client.connect()
    const db = client.db(database)
    await db.dropDatabase()
    await db.collection('orders').insertMany([
      { status: 'ok', amount: 10, tags: ['a'] },
      { status: 'ok', amount: 20 },
      { status: 'bad', amount: 30 }
    ])
    await db.collection('orders').createIndex({ status: 1 })
    await db.createCollection('ok_orders', {
      viewOn: 'orders',
      pipeline: [{ $match: { status: 'ok' } }]
    })
  })

  afterAll(async () => {
    await client?.db(database).dropDatabase().catch(() => {})
    await client?.close().catch(() => {})
  })

  it('测试连接', async () => {
    await expect(testMongoConnection(target)).resolves.toBeUndefined()
  })

  it('列出数据库、集合与索引', async () => {
    const databases = await listMongoDatabases(target, database)
    expect(databases.map((item) => item.name)).toContain(database)

    const collections = await listMongoCollections(target, database)
    expect(collections).toEqual(
      expect.arrayContaining([
        { name: 'orders', type: 'collection' },
        { name: 'ok_orders', type: 'view' }
      ])
    )

    const indexes = await listMongoIndexes(target, database, 'orders')
    expect(indexes.some((item) => item.name === 'status_1' && item.keys === 'status:1')).toBe(true)
  })

  it('find 支持过滤、排序与截断', async () => {
    const result = await runMongoFind(target, {
      connectionId: 'it',
      database,
      collection: 'orders',
      filter: { status: 'ok' },
      sort: { amount: -1 },
      limit: 1
    })
    expect(result.rowCount).toBe(1)
    expect(result.truncated).toBe(true)
    expect(result.columns[0]).toBe('_id')
  })

  it('aggregate 只读管道正常', async () => {
    const result = await runMongoAggregate(target, {
      connectionId: 'it',
      database,
      collection: 'orders',
      pipeline: [
        { $group: { _id: '$status', total: { $sum: '$amount' } } },
        { $sort: { _id: 1 } }
      ],
      limit: 10
    })
    expect(result.rowCount).toBe(2)
    expect(result.json).toContain('total')
  })

  it('count 与 distinct 正常', async () => {
    const count = await runMongoCount(target, {
      connectionId: 'it',
      database,
      collection: 'orders',
      filter: { status: 'ok' }
    })
    expect(count.rows[0][0]).toBe(2)

    const distinct = await runMongoDistinct(target, {
      connectionId: 'it',
      database,
      collection: 'orders',
      field: 'status',
      filter: {},
      limit: 10
    })
    expect(distinct.rows.map((row) => row[0]).sort()).toEqual(['bad', 'ok'])
  })

  it('视图可读', async () => {
    const result = await runMongoFind(target, {
      connectionId: 'it',
      database,
      collection: 'ok_orders',
      filter: {},
      limit: 10
    })
    expect(result.rowCount).toBe(2)
  })
})
