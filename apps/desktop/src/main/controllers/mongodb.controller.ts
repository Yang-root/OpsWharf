import type { IpcMain } from 'electron'
import type {
  MongoAggregateInput,
  MongoCollectionInput,
  MongoCountInput,
  MongoDistinctInput,
  MongoExportInput,
  MongoFindInput,
  MongoIndexInput,
  MongoObjectInput
} from '../../shared/api'
import {
  aggregateDocuments,
  countDocuments,
  distinctValues,
  exportMongoJson,
  findDocuments,
  listCollections,
  listDatabases,
  listIndexes
} from '../services/mongodb.service'

export function registerMongodbController(ipc: IpcMain): void {
  ipc.handle('mongodb:databases', (_event, input: MongoObjectInput) => listDatabases(input))
  ipc.handle('mongodb:collections', (_event, input: MongoCollectionInput) =>
    listCollections(input)
  )
  ipc.handle('mongodb:indexes', (_event, input: MongoIndexInput) => listIndexes(input))
  ipc.handle('mongodb:find', (_event, input: MongoFindInput) => findDocuments(input))
  ipc.handle('mongodb:aggregate', (_event, input: MongoAggregateInput) =>
    aggregateDocuments(input)
  )
  ipc.handle('mongodb:count', (_event, input: MongoCountInput) => countDocuments(input))
  ipc.handle('mongodb:distinct', (_event, input: MongoDistinctInput) =>
    distinctValues(input)
  )
  ipc.handle('mongodb:exportJson', (_event, input: MongoExportInput) =>
    exportMongoJson(input)
  )
}
