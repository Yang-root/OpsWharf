import { writeFile } from 'node:fs/promises'
import { BrowserWindow, dialog } from 'electron'
import type {
  ExportCsvResult,
  MongoAggregateInput,
  MongoCollectionInfo,
  MongoCollectionInput,
  MongoCountInput,
  MongoDatabaseInfo,
  MongoDistinctInput,
  MongoExportInput,
  MongoFindInput,
  MongoIndexInfo,
  MongoIndexInput,
  MongoObjectInput,
  MongoQueryResult
} from '../../shared/api'
import {
  listMongoCollections,
  listMongoDatabases,
  listMongoIndexes,
  runMongoAggregate,
  runMongoCount,
  runMongoDistinct,
  runMongoFind,
  type MongoTarget
} from '../connectors/mongodb.connector'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { getSecret } from '../models/secret.store'
import {
  asMongoObject,
  asMongoPipeline,
  assertMongoField,
  assertMongoLimit,
  assertMongoName
} from './mongodb-guard'

async function resolveTarget(
  connectionId: string
): Promise<{ connection: StoredConnection; target: MongoTarget }> {
  const items = await readConnections()
  const connection = items.find((item) => item.id === connectionId)
  if (!connection) throw new Error('连接不存在')
  if (connection.type !== 'mongodb') throw new Error('该连接不是 MongoDB 连接')
  if (!connection.mongoUri) throw new Error('该连接未配置 MongoDB 连接串')

  const password = await getSecret(connection.id)
  return {
    connection,
    target: { uri: connection.mongoUri, password: password ?? null }
  }
}

function normalizeSkip(value: unknown): number {
  const skip = Number(value ?? 0)
  if (!Number.isInteger(skip) || skip < 0) return 0
  return skip
}

export async function listDatabases(input: MongoObjectInput): Promise<MongoDatabaseInfo[]> {
  const { connection, target } = await resolveTarget(input.connectionId)
  return listMongoDatabases(target, connection.database)
}

export async function listCollections(
  input: MongoCollectionInput
): Promise<MongoCollectionInfo[]> {
  const database = assertMongoName(input.database, '数据库')
  const { target } = await resolveTarget(input.connectionId)
  return listMongoCollections(target, database)
}

export async function listIndexes(input: MongoIndexInput): Promise<MongoIndexInfo[]> {
  const database = assertMongoName(input.database, '数据库')
  const collection = assertMongoName(input.collection, '集合')
  const { target } = await resolveTarget(input.connectionId)
  return listMongoIndexes(target, database, collection)
}

export async function findDocuments(input: MongoFindInput): Promise<MongoQueryResult> {
  const database = assertMongoName(input.database, '数据库')
  const collection = assertMongoName(input.collection, '集合')
  const filter = input.filter === undefined ? {} : asMongoObject(input.filter, 'filter')
  const projection =
    input.projection === undefined ? undefined : asMongoObject(input.projection, 'projection')
  const sort = input.sort === undefined ? undefined : asMongoObject(input.sort, 'sort')
  const limit = assertMongoLimit(input.limit)
  const skip = normalizeSkip(input.skip)

  const { target } = await resolveTarget(input.connectionId)
  return runMongoFind(target, {
    connectionId: input.connectionId,
    database,
    collection,
    filter,
    ...(projection ? { projection } : {}),
    ...(sort ? { sort } : {}),
    limit,
    skip
  })
}

export async function aggregateDocuments(
  input: MongoAggregateInput
): Promise<MongoQueryResult> {
  const database = assertMongoName(input.database, '数据库')
  const collection = assertMongoName(input.collection, '集合')
  const pipeline = asMongoPipeline(input.pipeline)
  const limit = assertMongoLimit(input.limit)

  const { target } = await resolveTarget(input.connectionId)
  return runMongoAggregate(target, {
    connectionId: input.connectionId,
    database,
    collection,
    pipeline,
    limit
  })
}

export async function countDocuments(input: MongoCountInput): Promise<MongoQueryResult> {
  const database = assertMongoName(input.database, '数据库')
  const collection = assertMongoName(input.collection, '集合')
  const filter = input.filter === undefined ? {} : asMongoObject(input.filter, 'filter')

  const { target } = await resolveTarget(input.connectionId)
  return runMongoCount(target, {
    connectionId: input.connectionId,
    database,
    collection,
    filter
  })
}

/** 导出 canonical EJSON 文本；内容由主进程生成，不接受渲染层任意路径。 */
export async function exportMongoJson(input: MongoExportInput): Promise<ExportCsvResult> {
  const options = {
    title: '导出 MongoDB 结果',
    defaultPath: `${input.defaultName}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const picked = focused
    ? await dialog.showSaveDialog(focused, options)
    : await dialog.showSaveDialog(options)
  if (picked.canceled || !picked.filePath) return { saved: false }
  await writeFile(picked.filePath, input.json, 'utf8')
  return { saved: true, path: picked.filePath }
}

export async function distinctValues(input: MongoDistinctInput): Promise<MongoQueryResult> {
  const database = assertMongoName(input.database, '数据库')
  const collection = assertMongoName(input.collection, '集合')
  const field = assertMongoField(input.field)
  const filter = input.filter === undefined ? {} : asMongoObject(input.filter, 'filter')
  const limit = assertMongoLimit(input.limit)

  const { target } = await resolveTarget(input.connectionId)
  return runMongoDistinct(target, {
    connectionId: input.connectionId,
    database,
    collection,
    field,
    filter,
    limit
  })
}
