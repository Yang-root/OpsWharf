import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { app } from 'electron'
import type {
  Environment,
  ReleaseApplication,
  ReleaseWebhookConfig,
  ReleaseWebhookConfigInput,
  ReleaseWebhookLogEntry
} from '../../shared/api'
import { getSecret, removeSecret, setSecret } from '../models/secret.store'
import {
  appendReleaseWebhookLog,
  readReleaseApplications,
  readReleaseWebhookConfig,
  readReleaseWebhookLogs,
  writeReleaseWebhookConfig
} from '../models/release.repository'
import {
  assertHmacSecret,
  assertWebhookPort,
  verifyWebhookSignature
} from './release.model'
import {
  executeRelease,
  executeRollback,
  getRelease,
  listReleases,
  prepareRelease,
  prepareRollback,
  waitForRelease
} from './release.service'

const HOST = '127.0.0.1'
const REMOTE_HOST = '0.0.0.0'
const WEBHOOK_PATH = '/api/release/webhook'
const STATUS_PATH = '/api/release/status'
const MAX_BODY_BYTES = 16 * 1024
const HMAC_SECRET_ID = 'release-webhook:hmac'

let server: Server | null = null
let quitHooked = false

type WebhookAction = 'deploy' | 'rollback'

async function ensureToken(): Promise<ReleaseWebhookConfig> {
  const config = await readReleaseWebhookConfig()
  if (config.token) return config
  const next: ReleaseWebhookConfig = {
    ...config,
    token: randomBytes(24).toString('hex'),
    updatedAt: new Date().toISOString()
  }
  await writeReleaseWebhookConfig(next)
  return next
}

async function getHmacSecret(): Promise<string> {
  return (await getSecret(HMAC_SECRET_ID)) ?? ''
}

async function composeConfig(config: ReleaseWebhookConfig): Promise<ReleaseWebhookConfig> {
  return { ...config, hasHmacSecret: Boolean(await getHmacSecret()) }
}

async function stopServer(): Promise<void> {
  const current = server
  server = null
  if (!current) return
  current.closeAllConnections()
  await new Promise<void>((resolve) => current.close(() => resolve()))
}

async function startServer(port: number, remoteEnabled: boolean): Promise<void> {
  await stopServer()
  const host = remoteEnabled ? REMOTE_HOST : HOST
  const instance = createServer((request, response) => {
    void handleRequest(request, response).catch((error) => {
      console.error(
        'Webhook 请求处理失败',
        error instanceof Error ? error.message : String(error)
      )
      if (!response.headersSent) {
        sendJson(response, 500, { ok: false, message: 'Webhook 内部错误' })
      } else {
        response.end()
      }
    })
  })
  instance.requestTimeout = 600_000
  try {
    await new Promise<void>((resolve, reject) => {
      instance.once('error', reject)
      instance.listen(port, host, () => {
        instance.removeListener('error', reject)
        resolve()
      })
    })
  } catch (error) {
    instance.close()
    throw error
  }
  server = instance
}

export async function initializeReleaseWebhook(): Promise<void> {
  const config = await ensureToken()
  if (config.enabled) {
    const hasSecret = Boolean(await getHmacSecret())
    if (config.remoteEnabled && !hasSecret) {
      console.error('Webhook 远程监听已开启但缺少 HMAC 密钥，已跳过启动')
    } else {
      await startServer(config.port, config.remoteEnabled).catch((error) => {
        console.error(
          'Webhook 服务启动失败',
          error instanceof Error ? error.message : String(error)
        )
      })
    }
  }
  if (!quitHooked) {
    quitHooked = true
    app.once('before-quit', () => {
      void stopServer()
    })
  }
}

export async function getReleaseWebhookConfig(): Promise<ReleaseWebhookConfig> {
  return composeConfig(await ensureToken())
}

export async function saveReleaseWebhookConfig(
  input: ReleaseWebhookConfigInput
): Promise<ReleaseWebhookConfig> {
  if (!input || typeof input !== 'object') throw new Error('Webhook 配置无效')
  const port = assertWebhookPort(input.port)
  const enabled = input.enabled === true
  const remoteEnabled = input.remoteEnabled === true
  const previous = await ensureToken()
  let hasSecret = Boolean(await getHmacSecret())

  if (input.clearHmacSecret === true) {
    if (remoteEnabled) throw new Error('远程访问开启时不能清除 HMAC 密钥')
    await removeSecret(HMAC_SECRET_ID)
    hasSecret = false
  }
  if (typeof input.hmacSecret === 'string' && input.hmacSecret.length > 0) {
    const secret = assertHmacSecret(input.hmacSecret)
    await setSecret(HMAC_SECRET_ID, secret)
    hasSecret = true
  }
  if (remoteEnabled && !hasSecret) {
    throw new Error('远程访问必须先配置 HMAC 密钥')
  }

  const next: ReleaseWebhookConfig = {
    ...previous,
    enabled,
    port,
    remoteEnabled,
    hasHmacSecret: hasSecret,
    updatedAt: new Date().toISOString()
  }
  await writeReleaseWebhookConfig(next)
  if (enabled) {
    try {
      await startServer(port, remoteEnabled)
    } catch (error) {
      await writeReleaseWebhookConfig(previous)
      if (previous.enabled) {
        await startServer(previous.port, previous.remoteEnabled).catch(() => {})
      }
      throw new Error(
        `Webhook 端口 ${port} 监听失败：${error instanceof Error ? error.message : String(error)}`
      )
    }
  } else {
    await stopServer()
  }
  return composeConfig(next)
}

export async function rotateReleaseWebhookToken(): Promise<ReleaseWebhookConfig> {
  const config = await readReleaseWebhookConfig()
  const next: ReleaseWebhookConfig = {
    ...config,
    token: randomBytes(24).toString('hex'),
    updatedAt: new Date().toISOString()
  }
  await writeReleaseWebhookConfig(next)
  return composeConfig(next)
}

export async function listReleaseWebhookLogs(
  limit = 50
): Promise<ReleaseWebhookLogEntry[]> {
  return readReleaseWebhookLogs(limit)
}

function safeTokenEqual(input: string, expected: string): boolean {
  if (!input || !expected) return false
  const provided = Buffer.from(input)
  const target = Buffer.from(expected)
  if (provided.length !== target.length) return false
  return timingSafeEqual(provided, target)
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text)
  })
  response.end(text)
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        request.destroy()
        reject(new Error('请求体超过 16KB'))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function isEnvironment(value: unknown): value is Environment {
  return value === 'local' || value === 'test' || value === 'prod'
}

function resolveApplication(
  applications: ReleaseApplication[],
  body: Record<string, unknown>
): ReleaseApplication | null {
  if (typeof body.applicationId === 'string' && body.applicationId.trim()) {
    return applications.find((item) => item.id === body.applicationId) ?? null
  }
  if (typeof body.name === 'string' && body.name.trim() && isEnvironment(body.env)) {
    const name = body.name.trim()
    const env = body.env
    return applications.find((item) => item.name === name && item.env === env) ?? null
  }
  return null
}

function headerValue(request: IncomingMessage, name: string): string {
  const value = request.headers[name]
  return typeof value === 'string' ? value : Array.isArray(value) ? (value[0] ?? '') : ''
}

/** 令牌 + 可选 HMAC（配置了密钥就必须签名）。 */
async function authorize(
  request: IncomingMessage,
  payload: string
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const config = await readReleaseWebhookConfig()
  if (!safeTokenEqual(headerValue(request, 'x-release-token'), config.token)) {
    return { ok: false, status: 401, message: '令牌无效' }
  }
  const secret = await getHmacSecret()
  if (secret) {
    const signature = headerValue(request, 'x-release-signature')
    const timestamp = headerValue(request, 'x-release-timestamp')
    if (!verifyWebhookSignature(secret, timestamp, payload, signature)) {
      return { ok: false, status: 401, message: '签名无效或时间戳过期' }
    }
  }
  return { ok: true }
}

async function logRejected(
  application: ReleaseApplication | null,
  imageTag: string,
  action: WebhookAction,
  message: string
): Promise<void> {
  await appendReleaseWebhookLog({
    at: new Date().toISOString(),
    applicationId: application?.id ?? '',
    applicationName: application?.name ?? '未识别应用',
    env: application?.env ?? 'test',
    imageTag,
    action,
    result: 'rejected',
    message
  })
}

async function handleStatus(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL
): Promise<void> {
  const releaseId = (url.searchParams.get('releaseId') ?? '').trim()
  if (!releaseId) {
    sendJson(response, 400, { ok: false, message: '缺少 releaseId' })
    return
  }
  const auth = await authorize(request, releaseId)
  if (!auth.ok) {
    sendJson(response, auth.status, { ok: false, message: auth.message })
    return
  }
  try {
    const record = await getRelease(releaseId)
    sendJson(response, 200, {
      ok: true,
      releaseId: record.id,
      status: record.status,
      healthStatus: record.healthStatus,
      imageTag: record.imageTag,
      deployVersion: record.deployVersion,
      planId: record.planId,
      precheckGate: record.precheck?.gate ?? null,
      observation: record.observation
        ? {
            status: record.observation.status,
            recommendation: record.observation.recommendation,
            message: record.observation.message,
            errorRatePercent: record.observation.errorRatePercent,
            latencyAvgMs: record.observation.latencyAvgMs,
            errorLogHits: record.observation.errorLogHits
          }
        : null,
      message: record.message
    })
  } catch {
    sendJson(response, 404, { ok: false, message: '发布记录不存在' })
  }
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const url = new URL(request.url ?? '/', `http://${HOST}`)
  if (url.pathname === STATUS_PATH) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { ok: false, message: '只支持 GET' })
      return
    }
    await handleStatus(request, response, url)
    return
  }
  if (url.pathname !== WEBHOOK_PATH) {
    sendJson(response, 404, { ok: false, message: 'Not Found' })
    return
  }
  if (request.method !== 'POST') {
    sendJson(response, 405, { ok: false, message: '只支持 POST' })
    return
  }

  let raw = ''
  let body: Record<string, unknown>
  try {
    raw = await readBody(request)
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('请求体必须是 JSON 对象')
    }
    body = parsed as Record<string, unknown>
  } catch (error) {
    sendJson(response, 400, {
      ok: false,
      message: error instanceof Error ? error.message : '请求体解析失败'
    })
    return
  }

  const action: WebhookAction = body.action === 'rollback' ? 'rollback' : 'deploy'
  const imageTag = typeof body.imageTag === 'string' ? body.imageTag.trim() : ''
  const applications = await readReleaseApplications()
  const application = resolveApplication(applications, body)
  if (!application) {
    sendJson(response, 404, { ok: false, message: '发布应用不存在' })
    return
  }

  const config = await readReleaseWebhookConfig()
  if (!config.enabled) {
    await logRejected(application, imageTag, action, 'Webhook 未启用')
    sendJson(response, 403, { ok: false, message: 'Webhook 未启用' })
    return
  }
  const auth = await authorize(request, raw)
  if (!auth.ok) {
    await logRejected(application, imageTag, action, auth.message)
    sendJson(response, auth.status, { ok: false, message: auth.message })
    return
  }
  if (application.env === 'prod' && !application.webhookProd) {
    await logRejected(application, imageTag, action, '生产应用未授权 Webhook 发布')
    sendJson(response, 403, {
      ok: false,
      message: '生产应用未授权 Webhook 发布，请在应用设置中开启'
    })
    return
  }
  if (action === 'deploy' && !imageTag) {
    await logRejected(application, imageTag, action, '缺少 imageTag')
    sendJson(response, 400, { ok: false, message: '缺少 imageTag' })
    return
  }
  if ((await listReleases(application.id, 200)).some((item) => item.status === 'running')) {
    await logRejected(application, imageTag, action, '应用有进行中的发布')
    sendJson(response, 409, { ok: false, message: '应用有进行中的发布' })
    return
  }

  let releaseId = ''
  try {
    const started =
      action === 'rollback'
        ? await (async () => {
            const preview = await prepareRollback(application.id, { origin: 'webhook' })
            return executeRollback({
              previewId: preview.previewId,
              confirmedName: preview.connectionName
            })
          })()
        : await (async () => {
            const ticketId =
              typeof body.ticketId === 'string' && body.ticketId.trim()
                ? body.ticketId.trim()
                : undefined
            const preview = await prepareRelease(
              {
                applicationId: application.id,
                imageTag,
                ...(ticketId ? { ticketId } : {})
              },
              { origin: 'webhook' }
            )
            return executeRelease({
              previewId: preview.previewId,
              confirmedName: preview.connectionName
            })
          })()
    releaseId = started.id
    const final = await waitForRelease(started.id)
    const succeeded = final.status === 'succeeded'
    await appendReleaseWebhookLog({
      at: new Date().toISOString(),
      applicationId: application.id,
      applicationName: application.name,
      env: application.env,
      imageTag: final.imageTag,
      action,
      result: succeeded ? 'success' : 'failed',
      message: final.message,
      releaseId: final.id
    })
    sendJson(response, 200, {
      ok: succeeded,
      releaseId: final.id,
      status: final.status,
      healthStatus: final.healthStatus,
      imageTag: final.imageTag,
      deployVersion: final.deployVersion,
      message: final.message
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await appendReleaseWebhookLog({
      at: new Date().toISOString(),
      applicationId: application.id,
      applicationName: application.name,
      env: application.env,
      imageTag,
      action,
      result: 'rejected',
      message,
      ...(releaseId ? { releaseId } : {})
    })
    sendJson(response, 409, { ok: false, message })
  }
}
