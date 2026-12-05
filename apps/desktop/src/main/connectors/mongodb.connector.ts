import {
  BSON,
  Binary,
  Decimal128,
  Long,
  MongoClient,
  ObjectId,
  type Document,
  type Sort
} from 'mongodb'
import type {
  MongoAggregateInput,
  MongoCollectionInfo,
  MongoCountInput,
  MongoDatabaseInfo,
  MongoDistinctInput,
  MongoFindInput,
  MongoIndexInfo,
  MongoQueryResult,
  QueryCell
} from '../../shared/api'
import { buildMongoUri } from './mongodb-uri'

export interface MongoTarget {
  uri: string
  /** 仅保存在内存中，不写日志 / 错误信息 */
  password: string | null
}

const { EJSON } = BSON

const OPERATION_TIMEOUT_MS = 15_000
const CLIENT_TIMEOUT_MS = 20_000
const MAX_RESULT_BYTES = 5 * 1024 * 1024
const MAX_CELL_CHARS = 32 * 1024
const MAX_COLUMNS = 50

export function toFriendlyMongoMessage(error: unknown): string {
  const name = (error as { name?: string }).name ?? ''
  const code = (error as { code?: number }).code
  const raw = error instanceof Error ? error.message : String(error)

  if (name === 'MongoServerSelectionError') {
    return '无法连接 MongoDB：请检查地址、网络、TLS 与副本集配置'
  }
  if (name === 'MongoParseError') return `连接串格式不正确：${raw}`
  if (name === 'MongoNetworkError') return 'MongoDB 网络错误，请检查网络与 TLS 配置'
  if (name === 'MongoServerError' && code === 18) {
    return '认证失败：请检查用户名、密码与 authSource'
  }
  if (name === 'MongoServerError' && code === 13) {
    return '当前账号没有执行该操作的权限'
  }
  if (code === 50) return '查询超过 15 秒，已终止'
  if (/SSL|TLS|certificate/i.test(raw)) return `TLS 握手失败：${raw}`
  return raw || 'MongoDB 操作失败'
}

/** 每次操作独立建连，结束即关闭，避免后台连接泄漏。 */
async function withClient<T>(
  target: MongoTarget,
  run: (client: MongoClient) => Promise<T>
): Promise<T> {
  const client = new MongoClient(buildMongoUri(target.uri, target.password), {
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 8000,
    socketTimeoutMS: CLIENT_TIMEOUT_MS,
    maxPoolSize: 4
  })
  try {
    await client.connect()
    return await run(client)
  } catch (error) {
    const friendly = new Error(toFriendlyMongoMessage(error))
    // 保留原始错误码，供 listDatabases 权限回退判断
    ;(friendly as Error & { mongoCode?: number }).mongoCode = (error as { code?: number }).code
    throw friendly
  } finally {
    await client.close().catch(() => {})
  }
}

function truncateText(value: string): string {
  return value.length > MAX_CELL_CHARS ? `${value.slice(0, MAX_CELL_CHARS)}…` : value
}

function compactJson(value: unknown): string {
  try {
    return truncateText(EJSON.stringify(value, { relaxed: false }))
  } catch {
    return truncateText(String(value))
  }
}

/** 将 BSON 值转成可 IPC 序列化的单元格。 */
export function normalizeMongoValue(value: unknown): QueryCell {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return truncateText(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return value.toISOString()
  if (value instanceof ObjectId) return value.toHexString()
  if (value instanceof Long || value instanceof Decimal128) return value.toString()
  if (value instanceof Binary) return `0x${Buffer.from(value.buffer).toString('hex')}`
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex')}`
  if (Array.isArray(value) || typeof value === 'object') return compactJson(value)
  return String(value)
}

/** 顶层字段并集（_id 优先），上限 50 列。 */
export function mongoColumns(docs: readonly Record<string, unknown>[]): string[] {
  const columns: string[] = []
  for (const doc of docs) {
    for (const key of Object.keys(doc)) {
      if (columns.includes(key)) continue
      columns.push(key)
      if (columns.length >= MAX_COLUMNS) break
    }
    if (columns.length >= MAX_COLUMNS) break
  }
  const idIndex = columns.indexOf('_id')
  if (idIndex > 0) {
    columns.splice(idIndex, 1)
    columns.unshift('_id')
  }
  return columns
}

/** 构造表格 + canonical EJSON 结果；超过 5 MB 时逐步收缩文档数。 */
export function buildMongoResult(
  docs: Document[],
  truncatedInput: boolean,
  durationMs: number
): MongoQueryResult {
  let visible = docs
  let truncated = truncatedInput
  let json = EJSON.stringify(visible, null, 2, { relaxed: false })

  while (Buffer.byteLength(json, 'utf8') > MAX_RESULT_BYTES && visible.length > 1) {
    visible = visible.slice(0, Math.max(1, Math.floor(visible.length / 2)))
    truncated = true
    json = EJSON.stringify(visible, null, 2, { relaxed: false })
  }
  if (Buffer.byteLength(json, 'utf8') > MAX_RESULT_BYTES) {
    truncated = true
    json = JSON.stringify(
      { truncated: true, message: '结果超过 5 MB，请缩小查询范围后重试' },
      null,
      2
    )
  }

  const records = visible as Array<Record<string, unknown>>
  const columns = mongoColumns(records)
  const rows = records.map((doc) => columns.map((key) => normalizeMongoValue(doc[key])))
  return {
    columns,
    rows,
    rowCount: rows.length,
    durationMs,
    truncated,
    json
  }
}

function singleValueResult(
  column: string,
  value: QueryCell,
  durationMs: number,
  extraJson: Record<string, unknown>
): MongoQueryResult {
  return {
    columns: [column],
    rows: [[value]],
    rowCount: 1,
    durationMs,
    truncated: false,
    json: EJSON.stringify(extraJson, null, 2, { relaxed: false })
  }
}

export async function testMongoConnection(target: MongoTarget): Promise<void> {
  await withClient(target, async (client) => {
    await client.db('admin').command({ ping: 1 })
  })
}

export async function listMongoDatabases(
  target: MongoTarget,
  fallbackDatabase: string
): Promise<MongoDatabaseInfo[]> {
  try {
    return await withClient(target, async (client) => {
      const result = await client.db('admin').admin().listDatabases({ nameOnly: true })
      return result.databases.map((item) => ({ name: item.name, fallback: false }))
    })
  } catch (error) {
    const code = (error as { mongoCode?: number }).mongoCode
    if (code === 13 && fallbackDatabase) {
      return [{ name: fallbackDatabase, fallback: true }]
    }
    throw error
  }
}

export async function listMongoCollections(
  target: MongoTarget,
  database: string
): Promise<MongoCollectionInfo[]> {
  return withClient(target, async (client) => {
    const items = await client
      .db(database)
      .listCollections({}, { nameOnly: true })
      .toArray()
    return items.map((item) => ({
      name: item.name,
      type: item.type === 'view' ? 'view' : 'collection'
    }))
  })
}

export async function listMongoIndexes(
  target: MongoTarget,
  database: string,
  collection: string
): Promise<MongoIndexInfo[]> {
  return withClient(target, async (client) => {
    const items = await client.db(database).collection(collection).indexes()
    return items.map((item) => {
      const key = item.key as Record<string, unknown> | string
      const keys =
        typeof key === 'string'
          ? key
          : Object.entries(key)
              .map(([field, direction]) => `${field}:${String(direction)}`)
              .join(', ')
      return {
        name: item.name ?? '',
        keys,
        unique: item.unique === true
      }
    })
  })
}

export async function runMongoFind(
  target: MongoTarget,
  input: MongoFindInput
): Promise<MongoQueryResult> {
  return withClient(target, async (client) => {
    const started = Date.now()
    const limit = input.limit ?? 200
    const cursor = client
      .db(input.database)
      .collection(input.collection)
      .find((input.filter ?? {}) as Document, {
        ...(input.projection ? { projection: input.projection as Document } : {}),
        ...(input.sort ? { sort: input.sort as Sort } : {}),
        skip: input.skip ?? 0,
        limit: limit + 1,
        maxTimeMS: OPERATION_TIMEOUT_MS
      })
    try {
      const docs = await cursor.toArray()
      const truncated = docs.length > limit
      return buildMongoResult(
        truncated ? docs.slice(0, limit) : docs,
        truncated,
        Date.now() - started
      )
    } finally {
      await cursor.close().catch(() => {})
    }
  })
}

export async function runMongoAggregate(
  target: MongoTarget,
  input: MongoAggregateInput
): Promise<MongoQueryResult> {
  return withClient(target, async (client) => {
    const started = Date.now()
    const limit = input.limit ?? 200
    const cursor = client
      .db(input.database)
      .collection(input.collection)
      .aggregate(input.pipeline as Document[], {
        maxTimeMS: OPERATION_TIMEOUT_MS,
        allowDiskUse: false
      })
      .limit(limit + 1)
    try {
      const docs = await cursor.toArray()
      const truncated = docs.length > limit
      return buildMongoResult(
        truncated ? docs.slice(0, limit) : docs,
        truncated,
        Date.now() - started
      )
    } finally {
      await cursor.close().catch(() => {})
    }
  })
}

export async function runMongoCount(
  target: MongoTarget,
  input: MongoCountInput
): Promise<MongoQueryResult> {
  return withClient(target, async (client) => {
    const started = Date.now()
    const count = await client
      .db(input.database)
      .collection(input.collection)
      .countDocuments((input.filter ?? {}) as Document, { maxTimeMS: OPERATION_TIMEOUT_MS })
    return singleValueResult('count', count, Date.now() - started, { count })
  })
}

export async function runMongoDistinct(
  target: MongoTarget,
  input: MongoDistinctInput
): Promise<MongoQueryResult> {
  const limit = input.limit ?? 200
  return withClient(target, async (client) => {
    const started = Date.now()
    const values = await client
      .db(input.database)
      .collection(input.collection)
      .distinct(input.field, (input.filter ?? {}) as Document, {
        maxTimeMS: OPERATION_TIMEOUT_MS
      })
    const truncated = values.length > limit
    const visible = truncated ? values.slice(0, limit) : values
    return {
      columns: ['value'],
      rows: visible.map((value) => [normalizeMongoValue(value)]),
      rowCount: visible.length,
      durationMs: Date.now() - started,
      truncated,
      json: EJSON.stringify(
        { values: visible, total: values.length, truncated },
        null,
        2,
        { relaxed: false }
      )
    }
  })
}
