import { app } from 'electron'
import { join } from 'node:path'
import type { InsightState } from '../../shared/insights'
import { readJsonFile, writeJsonFile } from './json-file'

const path = () => join(app.getPath('userData'), 'insights.json')
type Store = InsightState & { version: 1 }

export async function readInsights(): Promise<Store> {
  const data = await readJsonFile<Store>(path(), { version: 1, checklists: [], links: [], reports: [] })
  if (data?.version !== 1 || ![data.checklists, data.links, data.reports].every(Array.isArray)) {
    throw new Error('诊断工作台数据格式异常，请检查本地配置')
  }
  return data
}

let queue = Promise.resolve()
// 写入前重新读取，避免复核与采集完成并发时覆盖彼此的数据。
export function updateInsights<T>(change: (data: InsightState) => T): Promise<T> {
  const task = queue.then(async () => {
    const store = await readInsights()
    const result = change(store)
    await writeJsonFile(path(), store)
    return result
  })
  queue = task.then(() => {}, () => {})
  return task
}
