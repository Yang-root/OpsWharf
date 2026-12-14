import { parentPort, workerData } from 'node:worker_threads'
import { verifySqliteFile } from './maintenance.sqlite'

try {
  parentPort?.postMessage(verifySqliteFile(workerData.path))
} catch {
  parentPort?.postMessage(null)
}
