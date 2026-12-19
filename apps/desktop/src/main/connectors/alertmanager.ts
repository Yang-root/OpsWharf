import { isIPv4 } from 'node:net'
import type { MonitorAlert } from '../../shared/incidents'

const MAX_BYTES = 2 * 1024 * 1024

function invalid(): never {
  throw new Error('监控响应格式无效或超过限制')
}

export function validateAddress(address: string): string {
  try {
    if (typeof address !== 'string' || address.length > 512) invalid()
    // 先检查原始字面地址，防止 URL 自动把缩写或整数地址转成回环地址。
    const match = /^(https?):\/\/(\[[a-f\d:]+\]|[a-z\d._-]+)(?::\d{1,5})?\/?$/i.exec(address)
    if (!match) invalid()
    const host = match[2]
    const url = new URL(address)
    if (url.port === '0' || !url.hostname) invalid()
    if (url.protocol === 'http:' && host !== '[::1]' && !(isIPv4(host) && host.startsWith('127.'))) invalid()
    return url.origin
  } catch {
    throw new Error('请填写 HTTPS 服务基址，HTTP 仅允许本机回环地址')
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return value as Record<string, unknown>
}

function parseAlert(value: unknown): MonitorAlert {
  const { fingerprint, startsAt, labels, status } = object(value)
  const observation = object(status).state
  const tags = object(labels)
  if (!Object.values(tags).every(v => typeof v === 'string')) invalid()
  if (typeof fingerprint !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(fingerprint)) invalid()
  if (typeof startsAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(startsAt) ||
    !Number.isFinite(Date.parse(startsAt)) || Number(startsAt.slice(11, 13)) > 23 ||
    new Date(startsAt.slice(0, 10)).toISOString().slice(0, 10) !== startsAt.slice(0, 10)) invalid()
  if (observation !== 'active' && observation !== 'suppressed' && observation !== 'unprocessed') invalid()
  const { instance = '', env = tags.environment ?? '', alertname = '外部监控告警', severity } = tags
  if (typeof instance !== 'string' || typeof env !== 'string' || typeof alertname !== 'string') invalid()
  // 资源标识不能截断后参与匹配。环境冲突时保留整批旧快照。
  if (!/^[\w.:\[\]-]{0,255}$/.test(instance) || !/^[\p{L}\d._-]{0,64}$/u.test(env) ||
    (tags.environment !== undefined && tags.environment !== env)) invalid()
  const title = /^[\p{L}\p{N} _./:()-]{1,120}$/u.test(alertname) && !/bearer\s/i.test(alertname)
    ? alertname : '外部监控告警'
  return {
    fingerprint, startsAt: Date.parse(startsAt), instance, env, title, observation,
    severity: severity === 'critical' || severity === 'warning' ? severity : 'info'
  }
}

async function readSnapshot(response: Response, token: string): Promise<MonitorAlert[]> {
  if (!response.body || response.status !== 200 || Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel()
    invalid()
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let body = ''
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > MAX_BYTES) invalid()
      body += decoder.decode(part.value, { stream: true })
    }
    const snapshot: unknown = JSON.parse(body + decoder.decode())
    if (!Array.isArray(snapshot) || snapshot.length > 1000) invalid()
    const alerts = snapshot.map(parseAlert)
    // 不信任监控端反射回来的认证信息。
    if (token && alerts.some(alert => Object.values(alert).some(v => typeof v === 'string' && v.includes(token)))) invalid()
    return alerts
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function fetchAlerts(address: string, token: string, signal: AbortSignal): Promise<MonitorAlert[]> {
  const base = validateAddress(address)
  try {
    const response = await fetch(base + '/api/v2/alerts', {
      method: 'GET', redirect: 'error', credentials: 'omit',
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)])
    })
    return await readSnapshot(response, token)
  } catch {
    throw new Error('监控同步失败，请检查地址、授权和响应格式')
  }
}
