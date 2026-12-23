import { withDeploymentLock } from './deployment-lock'
import { appendAiAudit } from '../ai/audit'
import { randomUUID, X509Certificate } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { BrowserWindow, dialog } from 'electron'
import type {
  ConnectionExportResult,
  ConnectionImportResult,
  ConnectionInput,
  ConnectionSummary,
  ConnectionType,
  Environment,
  TestConnectionResult,
  TlsMode
} from '../../shared/api'
import { testMysqlConnection, toFriendlyMessage } from '../connectors/mysql.connector'
import {
  testPostgresConnection,
  toFriendlyMessage as toPostgresFriendlyMessage
} from '../connectors/postgres.connector'
import { testRedisConnection } from '../connectors/redis.connector'
import { testSshConnection } from '../connectors/ssh.connector'
import { testSqliteConnection } from '../connectors/sqlite.connector'
import { testMongoConnection } from '../connectors/mongodb.connector'
import { parseMongoUri } from '../connectors/mongodb-uri'
import { isValidFingerprint } from '../connectors/ssh-hostkey'
import { sslOptionsFor } from '../connectors/tls-options'
import { readConnections, withConnections, nextRevision, type StoredConnection } from '../models/connection.repository'
import { getSecret, listSecretIds, updateSecrets } from '../models/secret.store'
import { parsePortableFile, toPortable, type PortableFile } from './connection-io'

type ConnectionBase = Omit<StoredConnection, 'id' | 'createdAt' | 'updatedAt'>

const TLS_MODES: readonly TlsMode[] = ['disable', 'require', 'verify-ca', 'verify-full']
const MAX_TLS_CA = 32 * 1024

/** TLS 模式归一化：未知值直接拒绝，避免"选了 verify 却退化成明文"。 */
function normalizeTlsMode(value: TlsMode | string | undefined): TlsMode {
  if (value === undefined || value === '') return 'disable'
  if (!TLS_MODES.includes(value as TlsMode)) throw new Error('不支持的 TLS 模式')
  return value as TlsMode
}

/**
 * CA 证书校验：支持多证书（根 + 中间）拼接，逐段解析。
 * 只做格式与可解析性校验，不做链验证——链验证发生在真实握手时。
 */
function normalizeTlsCa(pem: string | undefined): string {
  const value = (pem ?? '').trim()
  if (!value) return ''
  if (value.length > MAX_TLS_CA) throw new Error('CA 证书过长（上限 32KB）')

  const blocks = value.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []
  if (blocks.length === 0) throw new Error('CA 证书不是有效的 PEM 格式')
  for (const block of blocks) {
    try {
      // 逐段解析：Node 不接受拼接后的多证书文本
      new X509Certificate(block)
    } catch {
      throw new Error('CA 证书无法解析，请确认是 PEM 格式的证书文件')
    }
  }
  return value
}

/** 指纹校验：只对 SSH 有意义；空表示尚未固定。 */
function normalizeFingerprint(value: string | undefined): string {
  const fingerprint = (value ?? '').trim()
  if (!fingerprint) return ''
  if (!isValidFingerprint(fingerprint)) {
    throw new Error('主机指纹格式不正确，应为 SHA256: 开头的 base64')
  }
  return fingerprint
}

/** SQLite 只接受系统文件选择器风格的绝对路径，保存前再次确认文件存在。 */
async function resolveSqliteFile(filePath: string | undefined): Promise<string> {
  const path = (filePath ?? '').trim()
  if (!path) throw new Error('请选择 SQLite 数据库文件')
  if (!isAbsolute(path)) throw new Error('SQLite 数据库路径必须是绝对路径')

  let info
  try {
    info = await stat(path)
  } catch {
    throw new Error('数据库文件不存在或无法访问')
  }
  if (!info.isFile()) throw new Error('所选路径不是文件')
  return path
}

export async function validateConnection(input: ConnectionInput): Promise<ConnectionBase> {
  const name = input.name.trim()

  if (!name) throw new Error('连接名称不能为空')

  const type: ConnectionType = input.type
  if (
    type !== 'mysql' &&
    type !== 'postgres' &&
    type !== 'redis' &&
    type !== 'ssh' &&
    type !== 'sqlite' &&
    type !== 'mongodb'
  ) {
    throw new Error('不支持的连接类型')
  }

  const env: Environment = input.env
  if (env !== 'prod' && env !== 'test' && env !== 'local') {
    throw new Error('不支持的环境')
  }

  // MongoDB 以连接串为准，主机 / 端口 / 用户名仅用于展示，强制只读
  if (type === 'mongodb') {
    const parsed = parseMongoUri(input.mongoUri)
    return {
      name,
      type,
      host: parsed.host,
      port: parsed.port,
      username: parsed.username,
      database: parsed.database,
      mongoUri: parsed.uri,
      filePath: '',
      env,
      group: (input.group ?? '').trim().slice(0, 50),
      readonly: true,
      tlsMode: 'disable',
      tlsCa: '',
      hostKeyFingerprint: ''
    }
  }

  // SQLite 忽略主机 / 端口 / 用户名 / 密码，只保留文件路径且强制只读
  if (type === 'sqlite') {
    return {
      name,
      type,
      host: '',
      port: 0,
      username: '',
      database: '',
      filePath: await resolveSqliteFile(input.filePath),
      env,
      group: (input.group ?? '').trim().slice(0, 50),
      readonly: true,
      tlsMode: 'disable',
      tlsCa: '',
      hostKeyFingerprint: ''
    }
  }

  const host = input.host.trim()
  const username = input.username.trim()

  if (!host) throw new Error('主机不能为空')
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
    throw new Error('端口需在 1-65535 之间')
  }
  // Redis 支持无用户名（默认用户）与无密码，MySQL / SSH 必须填写用户名
  if (!username && type !== 'redis') throw new Error('用户名不能为空')

  const isSql = type === 'mysql' || type === 'postgres'
  const tlsMode: TlsMode = isSql ? normalizeTlsMode(input.tlsMode) : 'disable'
  const tlsCa = isSql ? normalizeTlsCa(input.tlsCa) : ''
  if (isSql && (tlsMode === 'verify-ca' || tlsMode === 'verify-full') && !tlsCa) {
    throw new Error('校验证书的 TLS 模式必须提供 CA 证书')
  }

  return {
    name,
    type,
    host,
    port: input.port,
    username,
    database: input.database.trim(),
    filePath: '',
    env,
    group: (input.group ?? '').trim().slice(0, 50),
    // Redis 由用户显式选择只读；SSH 仅提供只读能力
    readonly: type === 'ssh' ? true : input.readonly,
    tlsMode,
    tlsCa,
    hostKeyFingerprint: type === 'ssh' ? normalizeFingerprint(input.hostKeyFingerprint) : ''
  }
}

export async function listConnections(): Promise<ConnectionSummary[]> {
  const items = await readConnections()
  const secretIds = await listSecretIds()
  return items.map((item) => ({
    ...item,
    group: item.group ?? '',
    filePath: item.filePath ?? '',
    tlsMode: item.tlsMode ?? 'disable',
    tlsCa: item.tlsCa ?? '',
    hostKeyFingerprint: item.hostKeyFingerprint ?? '',
    mongoUri: item.mongoUri ?? '',
    hasSecret: secretIds.has(item.id),
    hasPrivateKey: secretIds.has(`${item.id}:privateKey`)
  }))
}

function validateRotation(input: ConnectionInput) {
  if(input.rotateCredentials!==true || !input.id || typeof input.id!=='string' || input.type==='sqlite' || (!input.password && !input.privateKey) ||
    [input.password,input.privateKey,input.passphrase].some(v=>v!==undefined && typeof v!=='string') ||
    ((input.privateKey || input.passphrase) && input.type!=='ssh') || (input.passphrase && !input.privateKey)) {
    throw Error('轮换须填写新密码或 SSH 私钥，口令须与新私钥一起提供')
  }
}

export async function saveConnection(input: ConnectionInput): Promise<ConnectionSummary> {
  if(!input.rotateCredentials) return saveValidatedConnection(input)
  const started=Date.now()
  let ok=false
  try {
    validateRotation(input)
    const result=await withDeploymentLock(input.id!,()=>saveValidatedConnection(input))
    ok=true
    return result
  } finally {
    await appendAiAudit({at:new Date(started).toISOString(),source:'user',tool:'connection:rotate',
      connectionId:input.id,status:ok?'ok':'error',durationMs:Date.now()-started,args:'{}'})
  }
}

async function saveValidatedConnection(input: ConnectionInput): Promise<ConnectionSummary> {
  const base = await validateConnection(input)
  return withConnections(async (items, replace) => {
    const index = items.findIndex(item => item.id === input.id)
    const current = items[index]
    if (input.id && !current) throw new Error('连接不存在或已被删除')
    if (current && (!input.expectedUpdatedAt || current.updatedAt !== input.expectedUpdatedAt)) {
      throw new Error('连接已更新，请刷新列表后重新编辑')
    }
    const now = new Date().toISOString()
    const saved: StoredConnection = current
      ? { ...current, ...base, updatedAt: nextRevision(current.updatedAt) }
      : { ...base, id: randomUUID(), createdAt: now, updatedAt: now }
    const next = [...items]
    if (current) next[index] = saved
    else next.push(saved)

    const changes: [string, string|null][] = []
    if(input.rotateCredentials) {
      if(!current || current.type!==saved.type) throw Error('轮换期间不能改变连接类型')
      changes.push([saved.id,input.password || null],[saved.id+':privateKey',input.privateKey || null],
        [saved.id+':passphrase',input.passphrase || null])
      saved.credentialRotatedAt=now
    } else if (saved.type !== 'sqlite') {
      if((!current && (input.password || input.privateKey)) || (input.password && saved.type!=='ssh')) saved.credentialRotatedAt=now
      if (input.password) changes.push([saved.id, input.password])
      if (input.privateKey) changes.push([saved.id + ':privateKey', input.privateKey])
      if (input.passphrase) changes.push([saved.id + ':passphrase', input.passphrase])
    }
    await replace(next)
    let secretIds: Set<string>
    try {
      secretIds = changes.length ? await updateSecrets(changes) : await listSecretIds()
    } catch {
      try {
        await replace(items)
      } catch {
        throw new Error('凭据未更新，连接配置回退失败，请暂停使用并核对配置')
      }
      throw new Error('凭据保存失败，连接配置已回退，请检查系统加密和文件权限后重试')
    }
    return {
      ...saved,
      group: saved.group ?? '',
      filePath: saved.filePath ?? '',
      mongoUri: saved.mongoUri ?? '',
      tlsMode: saved.tlsMode ?? 'disable',
      tlsCa: saved.tlsCa ?? '',
      hostKeyFingerprint: saved.hostKeyFingerprint ?? '',
      hasSecret: secretIds.has(saved.id),
      hasPrivateKey: secretIds.has(`${saved.id}:privateKey`)
    }
  })
}

export async function removeConnection(id: string, revision?: string): Promise<void> {
  await withConnections(async (items, replace) => {
    if (revision && !items.some(c => c.id === id && c.updatedAt === revision)) throw Error('连接已变化，请刷新后确认')
    const next = items.filter((item) => item.id !== id)
    if (next.length === items.length) throw new Error('连接不存在')
    await replace(next)
    try {
      await updateSecrets([[id, null], [id + ':privateKey', null], [id + ':passphrase', null]])
    } catch {
      throw new Error('连接已删除，但本地加密凭据清理失败，请检查密钥库文件权限')
    }
  })
}

/** 测试连接的 TLS 选项：与保存走同一套校验，verify-* 缺 CA 直接报错。 */
function testSslOptions(input: ConnectionInput): ReturnType<typeof sslOptionsFor> {
  const mode = normalizeTlsMode(input.tlsMode)
  const ca = normalizeTlsCa(input.tlsCa)
  if ((mode === 'verify-ca' || mode === 'verify-full') && !ca) {
    throw new Error('校验证书的 TLS 模式必须提供 CA 证书')
  }
  return sslOptionsFor({ tlsMode: mode, tlsCa: ca })
}

export async function testConnection(input: ConnectionInput): Promise<TestConnectionResult> {
  const started = Date.now()

  if(input.rotateCredentials) validateRotation(input)
  const existingId=input.rotateCredentials?undefined:input.id
  const storedPassword = input.password ? input.password : existingId ? await getSecret(existingId) : null

  if (input.type === 'mongodb') {
    try {
      const parsed = parseMongoUri(input.mongoUri)
      await testMongoConnection({ uri: parsed.uri, password: storedPassword ?? null })
      return { ok: true, message: '连接成功', latencyMs: Date.now() - started }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : '连接失败',
        latencyMs: Date.now() - started
      }
    }
  }

  if (input.type === 'sqlite') {
    try {
      const filePath = await resolveSqliteFile(input.filePath)
      await testSqliteConnection({ filePath })
      return { ok: true, message: '连接成功', latencyMs: Date.now() - started }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : '连接失败',
        latencyMs: Date.now() - started
      }
    }
  }

  if (input.type === 'redis') {
    try {
      await testRedisConnection({
        host: input.host.trim(),
        port: input.port,
        username: input.username.trim(),
        password: storedPassword ?? ''
      })
      return { ok: true, message: '连接成功', latencyMs: Date.now() - started }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '连接失败', latencyMs: Date.now() - started }
    }
  }

  if (input.type === 'ssh') {
    const privateKey = input.privateKey || (existingId ? (await getSecret(`${existingId}:privateKey`)) ?? '' : '')
    const passphrase = input.passphrase || (existingId ? (await getSecret(`${existingId}:passphrase`)) ?? '' : '')
    const password = storedPassword ?? ''

    if (!password && !privateKey) {
      return { ok: false, message: '请填写密码或私钥' }
    }

    try {
      await testSshConnection({
        host: input.host.trim(),
        port: input.port,
        username: input.username.trim(),
        password,
        privateKey,
        passphrase,
        hostKeyFingerprint: (input.hostKeyFingerprint ?? '').trim()
      })
      return { ok: true, message: '连接成功', latencyMs: Date.now() - started }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '连接失败', latencyMs: Date.now() - started }
    }
  }

  if (input.type === 'postgres') {
    const password = storedPassword
    if (!password) {
      return { ok: false, message: '请先填写密码' }
    }

    try {
      await testPostgresConnection({
        host: input.host.trim(),
        port: input.port,
        username: input.username.trim(),
        password,
        database: input.database.trim(),
        ssl: testSslOptions(input)
      })
      return { ok: true, message: '连接成功', latencyMs: Date.now() - started }
    } catch (error) {
      return {
        ok: false,
        message: toPostgresFriendlyMessage(error),
        latencyMs: Date.now() - started
      }
    }
  }

  const password = storedPassword
  if (!password) {
    return { ok: false, message: '请先填写密码' }
  }

  try {
    await testMysqlConnection({
      host: input.host.trim(),
      port: input.port,
      username: input.username.trim(),
      password,
      database: input.database.trim(),
      ssl: testSslOptions(input)
    })
    return { ok: true, message: '连接成功', latencyMs: Date.now() - started }
  } catch (error) {
    return { ok: false, message: toFriendlyMessage(error), latencyMs: Date.now() - started }
  }
}

/** 选择 SQLite 数据库文件：只返回绝对路径，不读取文件内容。 */
export async function pickSqliteFile(): Promise<string | null> {
  const options = {
    title: '选择 SQLite 数据库文件',
    properties: ['openFile' as const],
    filters: [
      { name: 'SQLite 数据库', extensions: ['db', 'sqlite', 'sqlite3'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const picked = focused
    ? await dialog.showOpenDialog(focused, options)
    : await dialog.showOpenDialog(options)
  if (picked.canceled || picked.filePaths.length === 0) return null
  return picked.filePaths[0]
}

/** 导出连接配置：仅名称、地址、环境与分组，不含任何凭据。 */
export async function exportConnections(scope?: { ids: string[]; revisions: Record<string,string>; check: () => void }): Promise<ConnectionExportResult> {
  const items = (await readConnections()).filter(c => !scope || scope.ids.includes(c.id))
  if (scope && items.length !== scope.ids.length) throw Error('导出目标已变化')
  const payload: PortableFile = {
    version: 1,
    exportedAt: new Date().toISOString(),
    connections: toPortable(items)
  }

  const stamp = new Date().toISOString().slice(0, 10)
  const options = {
    defaultPath: `connections-${stamp}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const picked = focused
    ? await dialog.showSaveDialog(focused, options)
    : await dialog.showSaveDialog(options)
  if (picked.canceled || !picked.filePath) return { saved: false, count: items.length }

  if (scope) {
    const current = await readConnections()
    if (!items.every(c => c.updatedAt === scope.revisions[c.id] &&
        current.some(item => item.id === c.id && item.updatedAt === c.updatedAt))) throw Error('导出目标已更新，请重新预览')
    scope.check()
  }
  await writeFile(picked.filePath, JSON.stringify(payload, null, 2), 'utf8')
  return { saved: true, path: picked.filePath, count: items.length }
}

/** 去重键：SQLite 没有主机端口，按文件路径区分同名的不同数据库。 */
function dedupeKey(item: {
  type: ConnectionType
  name: string
  host: string
  port: number
  filePath?: string
  mongoUri?: string
}): string {
  if (item.type === 'sqlite') return `sqlite|${item.name}|${item.filePath ?? ''}`
  if (item.type === 'mongodb') return `mongodb|${item.name}|${item.mongoUri ?? ''}`
  return `${item.type}|${item.name}|${item.host}|${item.port}`
}

/** 导入连接配置：逐条校验，按 type+name+host+port 去重；不导入任何凭据。 */
export async function importConnections(check?: () => void): Promise<ConnectionImportResult> {
  const options = {
    title: '选择连接配置文件',
    properties: ['openFile' as const],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const picked = focused
    ? await dialog.showOpenDialog(focused, options)
    : await dialog.showOpenDialog(options)
  if (picked.canceled || picked.filePaths.length === 0) return { imported: 0, skipped: 0 }

  const text = await readFile(picked.filePaths[0], 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('文件不是合法 JSON')
  }

  const { items, skipped } = parsePortableFile(parsed)
  if (items.length === 0) return { imported: 0, skipped }
  if (check) {
    check()
    const prodCount = items.filter(i => i.env === 'prod').length
    const choice = await dialog.showMessageBox({
      type:'warning',title:'核对导入连接',message:'将按原去重规则追加本地文件中的连接配置，已有项跳过',
      detail:'有效配置 ' + items.length + ' 项，其中生产 ' + prodCount + ' 项。不会导入密码或私钥，也不会自动授权。\n' +
        items.slice(0,20).map(c => [c.env,c.type,c.name.replace(/[\r\n]/g,' ').slice(0,60)].join(' · ')).join('\n') +
        (items.length > 20 ? '\n仅显示前 20 项。' : ''),
      buttons:['取消','确认导入'], defaultId:0, cancelId:0, noLink:true
    })
    if (choice.response !== 1) return { imported:0, skipped }
    check()
  }

  return withConnections(async (existing, replace) => {
    const keys = new Set(existing.map(dedupeKey))
    const now = new Date().toISOString()
    const next = [...existing]
    let imported = 0
    let duplicated = 0

    for (const item of items) {
      const key = dedupeKey(item)
      if (keys.has(key)) {
        duplicated += 1
        continue
      }
      keys.add(key)
      next.push({ ...item, id: randomUUID(), createdAt: now, updatedAt: now })
      imported += 1
    }

    check?.()
    if (imported > 0) await replace(next)
    return { imported, skipped: skipped + duplicated }
  })
}
