import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { app } from 'electron'

const queues = new Map<string, Promise<void>>()

// SQLite 只提供进程间互斥，JSON 仍用临时文件原子替换。进程退出时系统释放锁。
// 同时需要两把锁时先连接后凭据。回调内仅允许本地配置操作。
export async function withConfigLock<T>(
  name: 'connections' | 'secrets' | 'runbook-runs' | 'fault-events' | 'handover' | 'knowledge',
  operation: () => Promise<T>
): Promise<T> {
  const dir = app.getPath('userData')
  const path = join(dir, name + '.lock.sqlite')
  const previous = queues.get(path) ?? Promise.resolve()
  const task = previous.then(async () => {
    await mkdir(dir, { recursive: true })
    const db = new DatabaseSync(path)
    try {
      db.exec('PRAGMA busy_timeout=0')
      for (let attempt = 0; ; attempt++) {
        try {
          db.exec('BEGIN IMMEDIATE')
          break
        } catch (err) {
          if ((err as { errcode?: number }).errcode !== 5) throw err
          if (attempt >= 100) throw new Error('配置正在被其他进程更新，请刷新后重试')
          await delay(20)
        }
      }
      return await operation()
    } finally {
      db.close()
    }
  })
  const done = task.then(() => {}, () => {})
  queues.set(path, done)
  try {
    return await task
  } finally {
    if (queues.get(path) === done) queues.delete(path)
  }
}
