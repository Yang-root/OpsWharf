import { app } from 'electron'
import { join } from 'node:path'
import type { NodeEvent, NodeHistory, WorkerStatus } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

const config = () => join(app.getPath('userData'), 'inspection-node.json')
const history = () => join(app.getPath('userData'), 'inspection-node-history.json')
const eventKinds = new Set<NodeEvent>(['started', 'stopped', 'desktop', 'restarted', 'exhausted', 'resumed',
  'gap', 'success', 'failed', 'retry', 'alertError', 'drainTimeout', 'startupError', 'storageError'])
export function supportsNode() {
  return process.platform === 'win32' && app.isPackaged
}

export async function nodeEnabled() {
  const data = await readJsonFile(config(), { version: 1, enabled: false })
  if (data?.version !== 1 || typeof data.enabled !== 'boolean') throw new Error('独立巡检配置无效')
  return data.enabled
}

export function setNodeEnabled(enabled: boolean) {
  if (!supportsNode() || typeof enabled !== 'boolean') throw new Error('需要 Windows 打包版')
  return writeJsonFile(config(), { version: 1, enabled })
}

const validTime = (s: unknown) => typeof s === 'string' && Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString() === s

async function readHistory(): Promise<NodeHistory> {
  const data = await readJsonFile<NodeHistory>(history(), { heartbeat: '', events: [] })
  if (!Array.isArray(data?.events)) throw new Error('独立巡检历史无效')
  return {
    heartbeat: validTime(data.heartbeat) ? data.heartbeat : '',
    events: data.events.filter(e => e && validTime(e.at) && eventKinds.has(e.kind))
      .slice(0, 100).map(({ at, kind }) => ({ at, kind }))
  }
}

let queue = Promise.resolve()
export function recordNode(kind?: NodeEvent, heartbeat = false) {
  const next = queue.then(async () => {
    const data = await readHistory()
    const at = new Date().toISOString()
    if (heartbeat) data.heartbeat = at
    if (kind && eventKinds.has(kind)) data.events.unshift({ at, kind })
    data.events.length = Math.min(data.events.length, 100)
    await writeJsonFile(history(), data)
  })
  queue = next.catch(() => undefined)
  return next
}

export async function nodeStatus(): Promise<NonNullable<WorkerStatus['independent']>> {
  const supported = supportsNode()
  let enabled = false
  try {
    enabled = await nodeEnabled()
    return { enabled, supported, ...await readHistory() }
  } catch {
    return { enabled, supported, heartbeat: '', events: [], error: '无法读取独立巡检配置或历史，请检查本地存储。' }
  }
}
