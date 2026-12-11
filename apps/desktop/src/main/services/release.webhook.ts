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
import {
  appendReleaseWebhookLog,
  readReleaseApplications,
  readReleaseWebhookConfig,
  readReleaseWebhookLogs,
  writeReleaseWebhookConfig
} from '../models/release.repository'
import { assertWebhookPort } from './release.model'
import { executeRelease, listReleases, prepareRelease, waitForRelease } from './release.service'

const HOST = '127.0.0.1'
const WEBHOOK_PATH = '/api/release/webhook'
const MAX_BODY_BYTES = 16 * 1024

let server: Server | null = null
let quitHooked = false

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

async function stopServer(): Promise<void> {
  const current = server
  server = null
  if (!current) return
  current.closeAllConnections()
  await new Promise<void>((resolve) => current.close(() => resolve()))
}

async function startServer(port: number): Promise<void> {
  await stopServer()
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
      instance.listen(port, HOST, () => {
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
    await startServer(config.port).catch((error) => {
      console.error(
        'Webhook 服务启动失败',
        error instanceof Error ? error.message : String(error)
      )
    })
  }
  if (!quitHooked) {
    quitHooked = true
    app.once('before-quit', () => {
      void stopServer()
    })
  }
}

export async function getReleaseWebhookConfig(): Promise<ReleaseWebhookConfig> {
  return ensureToken()
}

export async function saveReleaseWebhookConfig(
  input: ReleaseWebhookConfigInput
): Promise<ReleaseWebhookConfig> {
  if (!input || typeof input !== 'object') throw new Error('Webhook 配置无效')
  const port = assertWebhookPort(input.port)
  const enabled = input.enabled === true
  const previous = await ensureToken()
  const next: ReleaseWebhookConfig = {
    ...previous,
    enabled,
    port,
    updatedAt: new Date().toISOString()
  }
  await writeReleaseWebhookConfig(next)
  if (enabled) {
    try {
      await startServer(port)
    } catch (error) {
      await writeReleaseWebhookConfig(previous)
      if (previous.enabled) {
        await startServer(previous.port).catch(() => {})
      }
      throw new Error(
        `Webhook 端口 ${port} 监听失败：${error instanceof Error ? error.message : String(error)}`
      )
    }
  } else {
    await stopServer()
  }
  return next
}

export async function rotateReleaseWebhookToken(): Promise<ReleaseWebhookConfig> {
  const config = await readReleaseWebhookConfig()
  const next: ReleaseWebhookConfig = {
    ...config,
    token: randomBytes(24).toString('hex'),
    updatedAt: new Date().toISOString()
  }
  await writeReleaseWebhookConfig(next)
  return next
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

async function logRejected(
  application: ReleaseApplication | null,
  imageTag: string,
  message: string
): Promise<void> {
  await appendReleaseWebhookLog({
    at: new Date().toISOString(),
    applicationId: application?.id ?? '',
    applicationName: application?.name ?? '未识别应用',
    env: application?.env ?? 'test',
    imageTag,
    result: 'rejected',
    message
  })
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const url = new URL(request.url ?? '/', `http://${HOST}`)
  if (url.pathname !== WEBHOOK_PATH) {
    sendJson(response, 404, { ok: false, message: 'Not Found' })
    return
  }
  if (request.method !== 'POST') {
    sendJson(response, 405, { ok: false, message: '只支持 POST' })
    return
  }

  let body: Record<string, unknown>
  try {
    const text = await readBody(request)
    const parsed = JSON.parse(text) as unknown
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

  const imageTag = typeof body.imageTag === 'string' ? body.imageTag.trim() : ''
  const applications = await readReleaseApplications()
  const application = resolveApplication(applications, body)
  if (!application) {
    sendJson(response, 404, { ok: false, message: '发布应用不存在' })
    return
  }

  const config = await readReleaseWebhookConfig()
  if (!config.enabled) {
    await logRejected(application, imageTag, 'Webhook 未启用')
    sendJson(response, 403, { ok: false, message: 'Webhook 未启用' })
    return
  }
  const token = request.headers['x-release-token']
  const provided = typeof token === 'string' ? token : Array.isArray(token) ? token[0] : ''
  if (!safeTokenEqual(provided, config.token)) {
    await logRejected(application, imageTag, '令牌无效')
    sendJson(response, 401, { ok: false, message: '令牌无效' })
    return
  }
  if (application.env === 'prod' && !application.webhookProd) {
    await logRejected(application, imageTag, '生产应用未授权 Webhook 发布')
    sendJson(response, 403, {
      ok: false,
      message: '生产应用未授权 Webhook 发布，请在应用设置中开启'
    })
    return
  }
  if (!imageTag) {
    await logRejected(application, imageTag, '缺少 imageTag')
    sendJson(response, 400, { ok: false, message: '缺少 imageTag' })
    return
  }
  if ((await listReleases(application.id, 200)).some((item) => item.status === 'running')) {
    await logRejected(application, imageTag, '应用有进行中的发布')
    sendJson(response, 409, { ok: false, message: '应用有进行中的发布' })
    return
  }

  let releaseId = ''
  try {
    const preview = await prepareRelease(
      { applicationId: application.id, imageTag },
      { origin: 'webhook' }
    )
    const started = await executeRelease({
      previewId: preview.previewId,
      confirmedName: preview.connectionName
    })
    releaseId = started.id
    const final = await waitForRelease(started.id)
    const succeeded = final.status === 'succeeded'
    await appendReleaseWebhookLog({
      at: new Date().toISOString(),
      applicationId: application.id,
      applicationName: application.name,
      env: application.env,
      imageTag,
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
      result: 'rejected',
      message,
      ...(releaseId ? { releaseId } : {})
    })
    sendJson(response, 409, { ok: false, message })
  }
}
