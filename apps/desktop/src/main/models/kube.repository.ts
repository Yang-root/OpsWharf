import { app, safeStorage } from 'electron'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { unlink } from 'node:fs/promises'
import type { InfraChange } from '../../shared/infra'
import { readJsonFile, writeJsonFile } from './json-file'
import type { Environment } from '../../shared/api'

export interface ClusterRef {
  connectionId: string
  revision: string
  env: Environment
  scope: string
  writable: boolean
  context: string
  endpoint: string
  fingerprint: string
  k3s: boolean
}
export interface KubeRun {
  id: string
  name: string
  planHash: string
  status: 'pending' | 'succeeded' | 'manual_takeover'
  uid?: string
  generation?: number
  specHash?: string
  previous?: string
  manifest: string
  rollbackOf?: string
}
export interface KubeStore {
  ref: ClusterRef
  runs: KubeRun[]
  changes?: { id: string; name: string; change: InfraChange; status: string; planHash: string }[]
}

export async function removeClusterRef(id: string) {
  await unlink(path(id))
}

function path(id: string) {
  return join(app.getPath('userData'), 'kube-targets', createHash('sha256').update(id).digest('hex') + '.json')
}
export async function requireEncryption() {
  if (!await safeStorage.isAsyncEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw Error('系统加密不可用，不能保存集群引用')
  }
}

export async function loadCluster(id: string): Promise<KubeStore | undefined> {
  const encoded = await readJsonFile<string | null>(path(id), null)
  if (encoded === null) return
  await requireEncryption()
  const data: KubeStore = JSON.parse((await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))).result)
  if (data.ref.connectionId !== id || !Array.isArray(data.runs)) throw Error('集群记录异常')
  return data
}
export async function saveCluster(data: KubeStore) {
  await requireEncryption()
  const encoded = await safeStorage.encryptStringAsync(JSON.stringify(data))
  await writeJsonFile(path(data.ref.connectionId), encoded.toString('base64'))
}
