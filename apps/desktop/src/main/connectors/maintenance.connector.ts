import createWorker from './maintenance.worker?nodeWorker'
import type { SnapshotSummary } from './maintenance.sqlite'

export async function verifyInWorker(path: string): Promise<SnapshotSummary | null> {
  return new Promise((resolve) => {
    const worker = createWorker({ workerData: { path } })
    const timer = setTimeout(() => { void worker.terminate() }, 20_000)
    let result: SnapshotSummary | null = null
    worker.once('message', (value: SnapshotSummary | null) => { result = value })
    worker.once('error', () => { result = null })
    worker.once('exit', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? result : null)
    })
  })
}
