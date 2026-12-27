import { createHmac, randomUUID } from 'node:crypto'
import { safeStorage } from 'electron'
import type { Delivery, FeishuInput, FeishuOptions, FeishuResult, FeishuState } from '../../shared/feishu'
import { defaults, withFeishuStore, type FeishuStore } from '../models/feishu.repository'
import { diagnosisSignals, digest, preview, type Signal } from './feishu.model'
import type { CheckResult } from '../../shared/incidents'

class InputError extends Error {}

function state(store: FeishuStore): FeishuState {
  const { enabled, alert, recovery, inspection, fault, diagnosis, independent, minimum } = store.options
  return {
    enabled, alert, recovery, inspection, fault, diagnosis, independent, minimum,
    configured: !!store.encrypted, revision: store.revision, mutedUntil: store.mutedUntil,
    history: store.history, preview
  }
}

function validateCredentials(url: unknown, secret: unknown) {
  if (typeof url !== 'string' || !/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]{8,128}$/.test(url)) {
    throw new InputError('请填写完整的飞书自定义机器人 HTTPS 地址。')
  }
  if (typeof secret !== 'string' || !/^[!-~]{8,256}$/.test(secret)) {
    throw new InputError('请同时填写机器人的签名密钥。')
  }
  return { url, secret }
}

function checkRevision(store: FeishuStore, revision: string) {
  if (typeof revision !== 'string' || revision !== store.revision) throw new InputError('配置已变更，请刷新后重试。')
}

async function checkEncryption() {
  if (!await safeStorage.isAsyncEncryptionAvailable() ||
    (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new InputError('系统安全存储不可用，请检查系统密钥服务。')
  }
}

async function save(input: FeishuInput): Promise<FeishuState> {
  const configured = withFeishuStore(store => {
    checkRevision(store, input?.revision)
    return !!store.encrypted
  })
  const { enabled, alert, recovery, inspection, fault, diagnosis = false, independent, minimum, muteMinutes } = input
  const options: FeishuOptions = { enabled, alert, recovery, inspection, fault, diagnosis, independent, minimum }
  if (![enabled, alert, recovery, inspection, fault, diagnosis, independent].every(v => typeof v === 'boolean')
    || !['warning', 'critical'].includes(minimum)
    || (muteMinutes !== undefined && ![0, 15, 60, 480, 1440].includes(muteMinutes))) {
    throw new InputError('请检查通知选项。')
  }
  if (enabled && ![alert, inspection, fault, diagnosis].some(Boolean)) throw new InputError('请至少选择一类通知。')
  if (recovery && !alert) throw new InputError('恢复消息需要先开启阈值告警。')
  const { url = '', secret = '' } = input
  const replace = url !== '' || secret !== '' || !configured
  let encrypted: string | undefined
  if (replace || enabled) await checkEncryption()
  if (replace) {
    const credentials = validateCredentials(url, secret)
    encrypted = (await safeStorage.encryptStringAsync(JSON.stringify(credentials))).toString('base64')
  }
  return withFeishuStore(store => {
    checkRevision(store, input.revision)
    if (encrypted) store.encrypted = encrypted
    if (replace || !enabled || !alert || !recovery || minimum !== store.options.minimum) store.active = {}
    store.revision = randomUUID()
    store.options = options
    if (muteMinutes !== undefined) store.mutedUntil = muteMinutes ? Date.now() + muteMinutes * 60000 : 0
    return state(store)
  }, true)
}

async function request(revision: string, encrypted: string, text: string, event: Signal): Promise<Delivery['status']> {
  try {
    await checkEncryption()
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))
    if (withFeishuStore(store => store.revision) !== revision) return 'cancelled'
    const value = JSON.parse(decrypted.result)
    const { url, secret } = validateCredentials(value.url, value.secret)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const sign = createHmac('sha256', timestamp + '\n' + secret).digest('base64')
    // 解密期间策略及资源绑定均可能变化，请求提交前再次核验。
    if (event.kind === 'diagnosis' && event.authorized?.() !== true) return 'cancelled'
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timestamp, sign, msg_type: 'text', content: { text } })
    })
    if (!response.ok) return 'failed'
    const body = await response.json() as { code?: unknown }
    return body?.code === 0 ? 'sent' : 'rejected'
  } catch (error) {
    return error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name) ? 'unknown' : 'failed'
  }
}

function allowed(store: FeishuStore, event: Signal, independent: boolean) {
  const options = store.options
  if (event.kind === 'test') return true
  return options.enabled === true && (!independent || options.independent === true)
    && options[event.kind] === true && (!event.severity || event.severity === 'critical' || options.minimum === 'warning')
}

function reserve(store: FeishuStore, event: Signal, independent: boolean): Delivery | undefined {
  if (!store.encrypted || !allowed(store, event, independent) || !Number.isFinite(event.at)) return
  const { kind, source, track } = event
  const key = digest(kind, source, track, kind === 'fault' ? event.text : null)
  const now = Date.now()
  if (kind !== 'test') {
    if (store.recent.includes(key)) return
    if (kind === 'recovery') {
      if (!track || !(store.active[track] < event.at)) return
      delete store.active[track]
    }
    store.recent = [key, ...store.recent.slice(0, 999)]
  }
  store.attempts = store.attempts.filter(time => time > now - 60000)
  const muted = kind !== 'test' && Math.min(event.at, now) < store.mutedUntil
  const limited = store.attempts.length >= 100 || store.attempts.filter(t => t > now - 1000).length >= 5
  const delivery: Delivery = {
    id: randomUUID(), at: now, kind, source, independent,
    reference: kind === 'test' ? '' : (track ?? key).slice(0, 10),
    status: muted ? 'muted' : limited ? 'limited' : 'unknown'
  }
  if (delivery.status === 'unknown') store.attempts.push(now)
  store.history = [delivery, ...store.history.slice(0, 99)]
  return delivery
}

async function deliver(revision: string, events: Signal[], independent: boolean, reserved?: (id:string) => void) {
  const pending = withFeishuStore(store => {
    checkRevision(store, revision)
    const batch = []
    for (const event of events) {
      const delivery = reserve(store, event, independent)
      if (delivery) reserved?.(delivery.id)
      if (delivery?.status === 'unknown') batch.push({ event, delivery, encrypted: store.encrypted })
    }
    return batch
  }, true)
  await Promise.all(pending.map(async ({ event, delivery, encrypted }) => {
    const text = event.kind === 'test' ? preview : '【OpsWharf】' + event.text + '\n'
      + new Date(event.at).toISOString() + ' · 编号 ' + delivery.reference
    const status = await request(revision, encrypted, text, event)
    withFeishuStore(store => {
      const entry = store.history.find(item => item.id === delivery.id)
      if (entry) entry.status = status
      if (revision === store.revision && status === 'sent' && event.kind === 'alert' && event.track && store.options.recovery) {
        store.active[event.track] = event.at
        const keys = Object.keys(store.active)
        if (keys.length > 500) delete store.active[keys[0]]
      }
    }, true)
  }))
}

// 每批最多并发五次。按采样顺序处理后续批次，避免恢复先于告警送达。
let queue = Promise.resolve()
export function publishFeishu(build: () => Signal[], independent = false): Promise<void> {
  try {
    const revision = withFeishuStore(s => s.options.enabled === true && (!independent || s.options.independent === true)
      ? s.revision : null)
    if (revision === null) return Promise.resolve()
    const events = build()
    if (events.length) queue = queue.then(() => deliver(revision, events, independent)).catch(() => {})
    return queue
  } catch {
    // 存储或采样不可用时不影响站内记录，也不记录可能包含敏感信息的异常。
    return Promise.resolve()
  }
}

export function publishDiagnosis(
  id: string, status: CheckResult['status'], severity: 'critical' | 'warning', authorized: () => boolean
): Promise<void> {
  return publishFeishu(() => diagnosisSignals(id, status, severity, authorized))
}

async function result(operation: () => FeishuState | Promise<FeishuState>): Promise<FeishuResult> {
  try {
    return { ok: true, state: await operation() }
  } catch (error) {
    return { ok: false, error: error instanceof InputError ? error.message : '飞书配置不可用，请检查本机存储或重新配置。' }
  }
}

export const feishu = {
  state: () => result(() => withFeishuStore(state)),
  save: (input: FeishuInput) => result(() => save(input)),
  clear: (revision: string) => result(() => withFeishuStore(store => {
    checkRevision(store, revision)
    Object.assign(store, defaults(), { revision: randomUUID(), attempts: store.attempts })
    return state(store)
  }, true)),
  test: (revision: string, reserved?: (id:string) => void) => result(async () => {
    withFeishuStore(store => {
      checkRevision(store, revision)
      if (!store.encrypted) throw new InputError('请先保存机器人配置。')
    })
    await deliver(revision, [{ kind: 'test', source: '', text: preview, at: Date.now() }], false, reserved)
    return withFeishuStore(state)
  })
}
