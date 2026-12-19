import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { readJsonFile, writeJsonFile } from './json-file'
import { withConfigLock } from './config-lock'

function secretsPath(): string {
  return join(app.getPath('userData'), 'secrets.json')
}

async function readSecrets(): Promise<Record<string, string>> {
  return readJsonFile<Record<string, string>>(secretsPath(), {})
}

async function writeSecrets(map: Record<string, string>): Promise<void> {
  await writeJsonFile(secretsPath(), map)
}

export async function setSecret(id: string, plain: string): Promise<void> {
  await updateSecrets([[id, plain]])
}

export async function updateSecrets(changes: [string, string | null][]): Promise<Set<string>> {
  return withConfigLock('secrets', async () => {
    const map = await readSecrets()
    let changed = false
    for (const [id, plain] of changes) {
      if (plain === null) {
        if (!Object.hasOwn(map, id)) continue
        delete map[id]
      } else {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密不可用，无法安全保存密码')
        map[id] = safeStorage.encryptString(plain).toString('base64')
      }
      changed = true
    }
    if (changed) await writeSecrets(map)
    return new Set(Object.keys(map))
  })
}

export async function getSecret(id: string): Promise<string | null> {
  const map = await readSecrets()
  const value = map[id]
  if (!value) return null
  return safeStorage.decryptString(Buffer.from(value, 'base64'))
}

export async function listSecretIds(): Promise<Set<string>> {
  return new Set(Object.keys(await readSecrets()))
}

export async function removeSecret(id: string): Promise<void> {
  await updateSecrets([[id, null]])
}
