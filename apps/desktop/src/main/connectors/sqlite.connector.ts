import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type {
  QueryResult,
  SqlObjectColumn,
  SqlObjectNamespace,
  SqlObjectTable
} from '../../shared/api'
import createSqliteWorker from './sqlite.worker?nodeWorker'
import type { SqliteWorkerRequest, SqliteWorkerResponse } from './sqlite.worker'

export interface SqliteTarget {
  filePath: string
}

export const SQLITE_ROW_LIMIT = 500
const WORKER_TIMEOUT = 15_000

/** 打开前先做文件级检查，给出比驱动更明确的中文错误。 */
async function assertReadableFile(filePath: string): Promise<void> {
  const path = typeof filePath === 'string' ? filePath.trim() : ''
  if (!path) throw new Error('请选择 SQLite 数据库文件')
  if (!isAbsolute(path)) throw new Error('SQLite 数据库路径必须是绝对路径')

  let info
  try {
    info = await stat(path)
  } catch {
    throw new Error('数据库文件不存在或无法访问')
  }
  if (!info.isFile()) throw new Error('所选路径不是文件')
}

/**
 * 创建一次性 worker 执行请求；超时后终止线程，避免主进程被长查询阻塞。
 * worker 内的错误已被翻译成中文，这里直接抛出。
 */
function callWorker(request: SqliteWorkerRequest): Promise<SqliteWorkerResponse> {
  return new Promise((resolve, reject) => {
    let worker: ReturnType<typeof createSqliteWorker>
    try {
      worker = createSqliteWorker({ workerData: request })
    } catch (error) {
      reject(new Error(error instanceof Error ? error.message : 'SQLite 工作线程启动失败'))
      return
    }

    let settled = false
    let timer: ReturnType<typeof setTimeout>
    const finish = (run: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      run()
    }

    timer = setTimeout(() => {
      finish(() => {
        void worker.terminate()
        reject(new Error('SQLite 查询超时（上限 15 秒），已终止工作线程'))
      })
    }, WORKER_TIMEOUT)

    worker.once('message', (message: SqliteWorkerResponse) => {
      finish(() => {
        if (message.ok) resolve(message)
        else reject(new Error(message.message))
      })
    })
    worker.once('error', (error: Error) => {
      finish(() => reject(new Error(`SQLite 执行失败：${error.message}`)))
    })
    worker.once('exit', (code) => {
      finish(() => reject(new Error(`SQLite 工作线程异常退出（code ${code}）`)))
    })
  })
}

export async function testSqliteConnection(target: SqliteTarget): Promise<void> {
  await assertReadableFile(target.filePath)
  await callWorker({ operation: 'test', filePath: target.filePath })
}

/** 只读查询：语句已由 SQL 守卫校验为单条只读语句，驱动层再以 authorizer 兜底。 */
export async function runSqliteQuery(
  target: SqliteTarget,
  sql: string,
  limit = SQLITE_ROW_LIMIT
): Promise<QueryResult> {
  await assertReadableFile(target.filePath)
  const response = await callWorker({
    operation: 'query',
    filePath: target.filePath,
    sql,
    limit
  })
  if (!response.ok || response.operation !== 'query') {
    throw new Error('SQLite 查询返回了意外结果')
  }
  return {
    columns: response.columns,
    rows: response.rows,
    rowCount: response.rowCount,
    durationMs: response.durationMs,
    truncated: response.truncated
  }
}

/** SQLite 只有 main 一个数据库，对象浏览器固定展示单命名空间。 */
export function listSqliteNamespaces(): SqlObjectNamespace[] {
  return [{ name: 'main', kind: 'database', isCurrent: true }]
}

export async function listSqliteTables(target: SqliteTarget): Promise<SqlObjectTable[]> {
  await assertReadableFile(target.filePath)
  const response = await callWorker({ operation: 'tables', filePath: target.filePath })
  if (!response.ok || response.operation !== 'tables') {
    throw new Error('SQLite 元数据查询返回了意外结果')
  }
  return response.tables
}

export async function listSqliteColumns(
  target: SqliteTarget,
  table: string
): Promise<SqlObjectColumn[]> {
  await assertReadableFile(target.filePath)
  const response = await callWorker({
    operation: 'columns',
    filePath: target.filePath,
    table
  })
  if (!response.ok || response.operation !== 'columns') {
    throw new Error('SQLite 元数据查询返回了意外结果')
  }
  return response.columns
}
