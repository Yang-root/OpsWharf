import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app } from 'electron'
import type { ScriptDefinition, ScriptInput } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

interface ScriptStoreFile {
  version: number
  scripts: ScriptDefinition[]
  /** 每个脚本最近 MAX_VERSIONS 个历史版本（不含当前版本） */
  versions: Record<string, ScriptDefinition[]>
}

const STORE_VERSION = 1
export const MAX_SCRIPTS = 100
export const MAX_VERSIONS = 5

function storePath(): string {
  return join(app.getPath('userData'), 'scripts.json')
}

function emptyStore(): ScriptStoreFile {
  return { version: STORE_VERSION, scripts: [], versions: {} }
}

/**
 * 脚本内容哈希：覆盖解释器、内容、参数、工作目录与超时。
 * 任一字段变化都必须让旧审批失效，因此不能只哈希 content。
 */
export function scriptContentHash(
  input: Pick<ScriptInput, 'interpreter' | 'content' | 'args' | 'workdir' | 'timeoutMs'>
): string {
  return createHash('sha256')
    .update(JSON.stringify([input.interpreter, input.content, input.args, input.workdir, input.timeoutMs]))
    .digest('hex')
}

async function readStore(): Promise<ScriptStoreFile> {
  const file = await readJsonFile<ScriptStoreFile>(storePath(), emptyStore())
  return {
    version: STORE_VERSION,
    scripts: Array.isArray(file.scripts) ? file.scripts : [],
    versions: file.versions && typeof file.versions === 'object' ? file.versions : {}
  }
}

export async function readScripts(): Promise<ScriptDefinition[]> {
  const store = await readStore()
  return [...store.scripts].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export async function readScript(id: string): Promise<ScriptDefinition | null> {
  const store = await readStore()
  return store.scripts.find((item) => item.id === id) ?? null
}

/** 历史版本按时间倒序；仅用于展示与追溯，不参与执行。 */
export async function readScriptVersions(id: string): Promise<ScriptDefinition[]> {
  const store = await readStore()
  return store.versions[id] ?? []
}

export async function saveScript(input: ScriptInput): Promise<ScriptDefinition> {
  const store = await readStore()
  const now = new Date().toISOString()
  const contentHash = scriptContentHash(input)

  if (input.id) {
    const index = store.scripts.findIndex((item) => item.id === input.id)
    if (index < 0) throw new Error('脚本不存在或已被删除')
    const existing = store.scripts[index]
    const next: ScriptDefinition = {
      ...existing,
      name: input.name,
      connectionId: input.connectionId,
      interpreter: input.interpreter,
      content: input.content,
      args: [...input.args],
      workdir: input.workdir,
      timeoutMs: input.timeoutMs,
      version: existing.version + 1,
      contentHash,
      updatedAt: now
    }
    store.versions[input.id] = [existing, ...(store.versions[input.id] ?? [])].slice(0, MAX_VERSIONS)
    store.scripts[index] = next
    await writeJsonFile(storePath(), store)
    return next
  }

  if (store.scripts.length >= MAX_SCRIPTS) {
    throw new Error(`脚本数量已达上限（${MAX_SCRIPTS}）`)
  }

  const created: ScriptDefinition = {
    id: randomUUID(),
    name: input.name,
    connectionId: input.connectionId,
    interpreter: input.interpreter,
    content: input.content,
    args: [...input.args],
    workdir: input.workdir,
    timeoutMs: input.timeoutMs,
    version: 1,
    contentHash,
    createdAt: now,
    updatedAt: now
  }
  store.scripts.push(created)
  await writeJsonFile(storePath(), store)
  return created
}

export async function removeScript(id: string): Promise<void> {
  const store = await readStore()
  const next = store.scripts.filter((item) => item.id !== id)
  if (next.length === store.scripts.length) return
  store.scripts = next
  delete store.versions[id]
  await writeJsonFile(storePath(), store)
}
