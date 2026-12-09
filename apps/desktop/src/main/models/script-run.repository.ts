import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { ScriptRunDetail, ScriptRunSummary } from '../../shared/api'

export const MAX_SCRIPT_RUNS = 500

let cachedCount: number | null = null
let writeQueue: Promise<void> = Promise.resolve()

async function runPath(): Promise<string> {
  const dir = app.getPath('userData')
  await mkdir(dir, { recursive: true })
  return join(dir, 'script-runs.jsonl')
}

async function readLines(path: string): Promise<string[]> {
  try {
    const text = await readFile(path, 'utf8')
    return text.split('\n').filter((line) => line.trim())
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return []
    throw error
  }
}

function toSummary(detail: ScriptRunDetail): ScriptRunSummary {
  const { stdout: _stdout, stderr: _stderr, verifyOutput: _verifyOutput, cleanupWarning: _cleanupWarning, ...summary } = detail
  return summary
}

/** 追加运行详情；超过 500 条时重写文件只保留最新记录。串行写入避免并发竞争。 */
export function appendScriptRun(detail: ScriptRunDetail): Promise<void> {
  const task = writeQueue.then(async () => {
    const path = await runPath()
    await appendFile(path, `${JSON.stringify(detail)}\n`, 'utf8')

    if (cachedCount === null) {
      cachedCount = (await readLines(path)).length
    } else {
      cachedCount += 1
    }

    if (cachedCount > MAX_SCRIPT_RUNS) {
      const lines = (await readLines(path)).slice(-MAX_SCRIPT_RUNS)
      await writeFile(path, lines.length > 0 ? `${lines.join('\n')}\n` : '', 'utf8')
      cachedCount = lines.length
    }
  })
  writeQueue = task.catch(() => {})
  return task
}

export async function readScriptRuns(limit = 50): Promise<ScriptRunSummary[]> {
  const bounded = Math.min(Math.max(Math.trunc(limit), 1), MAX_SCRIPT_RUNS)
  const lines = await readLines(await runPath())
  const items: ScriptRunSummary[] = []
  for (const line of lines.slice(-bounded)) {
    try {
      items.push(toSummary(JSON.parse(line) as ScriptRunDetail))
    } catch {
      // 跳过损坏行，避免一条记录拖垮整个历史
    }
  }
  return items.reverse()
}

export async function readScriptRun(id: string): Promise<ScriptRunDetail | null> {
  const lines = await readLines(await runPath())
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const detail = JSON.parse(lines[index]) as ScriptRunDetail
      if (detail.id === id) return detail
    } catch {
      // 跳过损坏行
    }
  }
  return null
}
