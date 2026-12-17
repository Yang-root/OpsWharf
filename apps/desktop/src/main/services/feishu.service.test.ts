import { safeStorage } from 'electron'
import { createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FeishuInput, FeishuResult } from '../../shared/feishu'
import { defaults, withFeishuStore } from '../models/feishu.repository'
import { readNotifications, writeAlertStore, type StoredAlertRule } from '../models/alert.repository'
import { evaluateAlertsForRun, type AlertRunEvaluationInput } from './alert.service'
import { feishu, publishDiagnosis, publishFeishu } from './feishu.service'
import { faultSignals, preview, runSignals } from './feishu.model'

const mock = vi.hoisted(() => ({ dir: '', available: true }))
vi.mock('electron', () => ({
  app: { getPath: () => mock.dir },
  BrowserWindow: { getAllWindows: () => [] },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => mock.available,
    getSelectedStorageBackend: () => 'test',
    encryptStringAsync: async (text: string) => Buffer.from(text).reverse(),
    decryptStringAsync: async (data: Buffer) => ({ result: data.reverse().toString() })
  }
}))
vi.mock('../models/connection.repository', () => ({ readConnections: async () => [] }))

const send = vi.fn<typeof fetch>()
const url = 'https://open.feishu.cn/open-apis/bot/v2/hook/test-token-only'
const secret = 'isolated-test-only'
const input: FeishuInput = { ...defaults().options, enabled: true, revision: 'initial', url, secret }
const rule: StoredAlertRule = {
  id: 'rule1', name: 'private rule', templateId: 'template', metric: 'rowCount', threshold: 5,
  cooldownMinutes: 30, severity: 'critical', connectionIds: [], operator: 'gt', enabled: true,
  createdAt: 'v1', updatedAt: 'v1'
}
function sample(n: number, rows: number, connectionId = 'db'): AlertRunEvaluationInput {
  const item = { connectionId, name: '10.0.0.1', durationMs: 1, ok: true }
  const info = { templateId: 'template', templateName: 'private', startedAt: new Date().toISOString(),
    durationMs: 1, successCount: 1, failureCount: 0 }
  return {
    batchFailure: false, connectionIds: [connectionId],
    record: { ...info, id: 'run-' + n, taskId: 'task', taskName: 'private', trigger: 'schedule',
      status: 'success', attempts: 1, finishedAt: new Date(Date.now() + n * 1000).toISOString(), items: [item] },
    report: { ...info, type: 'mysql', items: [{ ...item, type: 'mysql', query: {
      rows: [], columns: ['select private'], rowCount: rows, truncated: false
    } }] }
  }
}
function fault(id: string) {
  return faultSignals({ id, status: 'failed', updatedAt: new Date().toISOString() })
}
async function unwrap(promise: Promise<FeishuResult>) {
  const result = await promise
  if (!result.ok) throw new Error(result.error)
  return result.state
}
async function evaluate(data: AlertRunEvaluationInput) {
  await evaluateAlertsForRun(data)
  await publishFeishu(() => [])
}
beforeEach(() => {
  mock.dir = mkdtempSync(join(tmpdir(), 'ops067-'))
  mock.available = true
  send.mockReset().mockImplementation(async () => Response.json({ code: 0 }))
  vi.stubGlobal('fetch', send)
})
afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(mock.dir, { recursive: true, force: true })
})

it('默认关闭，拒绝任意域、端口、重定向参数、凭据不全、无加密环境和无效开关', async () => {
  expect(await unwrap(feishu.state())).toMatchObject({ configured: false, enabled: false, independent: false })
  await evaluate(sample(1, 9))
  for (const address of [url + '?x', url + '/..', url.replace('https', 'http'),
    url.replace('.cn/', '.cn:443/'), url.replace('.cn/', '.cn@example.com/'), url + '#x', '']) {
    expect((await feishu.save({ ...input, url: address })).ok).toBe(false)
  }
  expect((await feishu.save({ ...input, secret: '' })).ok).toBe(false)
  expect((await feishu.save({ ...input, muteMinutes: -1 })).ok).toBe(false)
  expect((await feishu.save({ ...input, enabled: 1 } as unknown as FeishuInput)).ok).toBe(false)
  mock.available = false
  expect((await feishu.save(input)).ok).toBe(false)
  expect(send).not.toHaveBeenCalled()
})

it('仅发送固定测试消息，验证签名、替换、过期保护、加密和清除', async () => {
  const saved = await unwrap(feishu.save({ ...input, enabled: false, muteMinutes: 60 }))
  expect(JSON.stringify(saved)).not.toMatch(/test-token-only|isolated-test-only|encrypted/)
  expect(readFileSync(join(mock.dir, 'feishu-v1.sqlite')).toString()).not.toMatch(/test-token-only|isolated-test-only/)
  await publishFeishu(() => fault('1'))
  expect(send).not.toHaveBeenCalled()
  const tested = await unwrap(feishu.test(saved.revision))
  expect(tested.history[0].status).toBe('sent')
  const [target, init] = send.mock.calls[0]
  expect(target).toBe(url)
  expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
  expect(init?.signal).toBeTruthy()
  const body = JSON.parse(String(init?.body))
  const signature = createHmac('sha256', body.timestamp + '\n' + secret).digest('base64')
  expect(body).toEqual({ timestamp: expect.stringMatching(/^\d+$/), sign: signature, msg_type: 'text', content: { text: preview } })
  const next = await unwrap(feishu.save({ ...saved, url: url + '2', secret: secret + '2' }))
  expect((await feishu.test(saved.revision)).ok).toBe(false)
  expect((await feishu.clear(saved.revision)).ok).toBe(false)
  await feishu.test(next.revision)
  expect(send.mock.calls[1][0]).toBe(url + '2')
  expect(await unwrap(feishu.clear(next.revision))).toMatchObject({ configured: false, history: [], enabled: false })
  expect(withFeishuStore(s => s.encrypted)).toBe('')
})

it('复用站内冷却，缺失、采集失败、过期、无关目标或规则变更不能触发恢复', async () => {
  await unwrap(feishu.save(input))
  await writeAlertStore({ rules: [rule], cooldowns: {} })
  await evaluate(sample(2, 10))
  await evaluate(sample(3, 11))
  await evaluate({ ...sample(4, 0), report: null, batchFailure: true })
  const failed = sample(5, 0)
  failed.record.items[0].ok = false
  await evaluate(failed)
  await evaluate(sample(6, 1, 'other'))
  await evaluate(sample(1, 1))
  await writeAlertStore({ rules: [{ ...rule, updatedAt: 'v2' }], cooldowns: {} })
  await evaluate(sample(7, 1))
  expect(send).toHaveBeenCalledTimes(1)
  await writeAlertStore({ rules: [rule], cooldowns: {} })
  await evaluate(sample(8, 1))
  await evaluate(sample(9, 1))
  expect(send).toHaveBeenCalledTimes(2)
  expect((await readNotifications())).toHaveLength(1)
  expect(JSON.stringify(send.mock.calls.map(c => c[1]?.body))).not.toMatch(/10\.0\.0\.1|private|run-|select/)
  expect(String(send.mock.calls[1][1]?.body)).toContain('指标恢复')
  const delivery = (await unwrap(feishu.state())).history
  expect(delivery[0].reference).toBe(delivery[1].reference)
  expect(delivery.map(d => d.source)).toEqual(['run-8', 'run-2'])
})

it('仅推送已授权的节点摘要，不推手动任务、警告、未订阅类别或进行中故障', async () => {
  const s = await unwrap(feishu.save({ ...input, inspection: true }))
  await writeAlertStore({ rules: [{ ...rule, severity: 'warning' }], cooldowns: {} })
  const manual = sample(1, 10)
  manual.record.trigger = 'manual'
  await evaluate(manual)
  await evaluate({ ...sample(2, 2), independent: true })
  await publishFeishu(() => fault('1'))
  expect(faultSignals({ id: 'x', status: 'diagnosing', updatedAt: '' })).toEqual([])
  expect(send).not.toHaveBeenCalled()
  await unwrap(feishu.save({ ...s, independent: true }))
  await writeAlertStore({ rules: [], cooldowns: {} })
  await evaluate({ ...sample(3, 1), independent: true })
  expect(send).toHaveBeenCalledTimes(1)
  expect((await unwrap(feishu.state())).history[0]).toMatchObject({ independent: true, kind: 'inspection', source: 'run-3' })
})

it('运行级告警要求范围相同且采样完整', () => {
  const { record } = sample(1, 0)
  const context = { ...record, runId: '1', connectionIds: ['db','other'] }
  const rules: StoredAlertRule[] = [{ ...rule, metric: 'runFailureCount' }]
  expect(runSignals(context, record, rules, []).map(e => e.kind)).toEqual(['inspection'])
  context.items.push({ ...record.items[0], connectionId: 'other' })
  expect(runSignals(context, record, rules, []).map(e => e.kind)).toEqual(['recovery','inspection'])
})

it('静默与失败均不重放，记录脱敏，超时未知且不自动重试', async () => {
  const muted = await unwrap(feishu.save({ ...input, fault: true, muteMinutes: 15 }))
  await publishFeishu(() => fault('1'))
  await unwrap(feishu.save({ ...muted, muteMinutes: 0 }))
  await publishFeishu(() => fault('1'))
  expect(send).not.toHaveBeenCalled()
  send.mockResolvedValueOnce(Response.json({ code: 9, msg: secret }))
    .mockResolvedValueOnce(new Response('invalid'))
    .mockResolvedValueOnce(new Response('failure', { status: 503 }))
    .mockRejectedValueOnce(new DOMException(secret, 'TimeoutError'))
  await Promise.all(['2', '3', '4', '5', '5'].map(id => publishFeishu(() => fault(id))))
  const state = await unwrap(feishu.state())
  expect(state.history.map(r => r.status)).toEqual(['unknown','failed','failed','rejected','muted'])
  expect(JSON.stringify(state)).not.toContain(secret)
  expect(send).toHaveBeenCalledTimes(4)
})

it('每秒与每分钟限频，历史最多 100 条', async () => {
  await unwrap(feishu.save({ ...input, fault: true }))
  await publishFeishu(() => Array.from({ length: 110 }, (_, i) => fault(String(i))).flat())
  expect(send).toHaveBeenCalledTimes(5)
  withFeishuStore(s => { s.attempts = Array(100).fill(Date.now() - 2000) }, true)
  await publishFeishu(() => fault('next'))
  const state = await unwrap(feishu.state())
  expect(state.history).toHaveLength(100)
  expect(state.history[0].status).toBe('limited')
  expect(send).toHaveBeenCalledTimes(5)
})

it('投递不阻塞站内告警，切换机器人后丢弃旧队列', async () => {
  const saved = await unwrap(feishu.save({ ...input, fault: true }))
  let release!: (value: Response) => void
  send.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  await writeAlertStore({ rules: [rule], cooldowns: {} })
  await evaluateAlertsForRun(sample(1, 10))
  expect(await readNotifications()).toHaveLength(1)
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  const queued = publishFeishu(() => fault('old'))
  await unwrap(feishu.save({ ...saved, url: url + '2', secret }))
  release(Response.json({ code: 0 }))
  await queued
  await evaluate(sample(2, 1))
  expect(send).toHaveBeenCalledTimes(1)
})

it('批次整体失败时摘要说明无逐项结果，隐藏异常正文', async () => {
  await unwrap(feishu.save({ ...input, inspection: true }))
  const data = sample(1, 0)
  await evaluate({ ...data, report: null, batchFailure: true, record: {
    ...data.record, status: 'failed', items: [], successCount: 0, failureCount: 0, message: 'secret SQL'
  } })
  expect(String(send.mock.calls[0][1]?.body)).toContain('整批执行失败')
  expect(String(send.mock.calls[0][1]?.body)).not.toMatch(/成功 0|secret SQL/)
})

it('自动诊断旧配置默认关闭，需双重授权，按事件等级筛选并只发一次固定结果', async () => {
  await unwrap(feishu.save(input))
  withFeishuStore(store => { Reflect.deleteProperty(store.options, 'diagnosis') }, true)
  const old = await unwrap(feishu.state())
  expect(old.diagnosis).toBe(false)
  const source = 'private-event'
  await publishDiagnosis(source, 'ok', 'critical', () => true)
  await unwrap(feishu.save({ ...old, alert: false, recovery: false, diagnosis: true }))
  await publishDiagnosis(source, 'critical', 'warning', () => true)
  await publishDiagnosis(source, 'failed', 'critical', () => false)
  expect(send).not.toHaveBeenCalled()
  await publishDiagnosis(source, 'ok', 'critical', () => true)
  await publishDiagnosis(source, 'failed', 'critical', () => true)
  expect(send).toHaveBeenCalledTimes(1)
  const body = JSON.parse(String(send.mock.calls[0][1]?.body))
  expect(body.content.text).toMatch(/^【OpsWharf】自动诊断 · 未发现异常\n[\dT:.Z-]+ · 编号 [a-f0-9]{10}$/)
  expect((await unwrap(feishu.state())).history[0]).toMatchObject({ kind: 'diagnosis', source, status: 'sent' })
})

it('自动诊断共用静默和频率上限，网络错误不重放', async () => {
  const muted = await unwrap(feishu.save({ ...input, diagnosis: true, minimum: 'warning', muteMinutes: 15 }))
  await publishDiagnosis('one', 'partial', 'warning', () => true)
  await unwrap(feishu.save({ ...muted, muteMinutes: 0 }))
  send.mockRejectedValueOnce(new Error(secret))
  await publishDiagnosis('two', 'failed', 'warning', () => true)
  await publishDiagnosis('two', 'failed', 'warning', () => true)
  withFeishuStore(store => { store.attempts = Array(100).fill(Date.now()) }, true)
  await publishDiagnosis('three', 'critical', 'critical', () => true)
  expect(send).toHaveBeenCalledTimes(1)
  expect((await unwrap(feishu.state())).history.map(row => row.status)).toEqual(['limited', 'failed', 'muted'])
})

it('解密期间撤销自动诊断策略后不得投递', async () => {
  await unwrap(feishu.save({ ...input, diagnosis: true }))
  let allowed = true
  const decrypt = vi.spyOn(safeStorage, 'decryptStringAsync').mockImplementationOnce(async () => {
    allowed = false
    return { result: JSON.stringify({ url, secret }), shouldReEncrypt: false }
  })
  try {
    await publishDiagnosis('pending', 'critical', 'critical', () => allowed)
    expect(send).not.toHaveBeenCalled()
    expect((await unwrap(feishu.state())).history[0].status).toBe('cancelled')
  } finally {
    decrypt.mockRestore()
  }
})

it('异步解密期间撤回授权阻止请求', async () => {
  const saved = await unwrap(feishu.save({ ...input, fault: true }))
  const decrypt = vi.spyOn(safeStorage, 'decryptStringAsync').mockImplementationOnce(async () => {
    await unwrap(feishu.save({ ...saved, enabled: false }))
    return { result: JSON.stringify({ url, secret }), shouldReEncrypt: false }
  })
  try {
    await publishFeishu(() => fault('disabled'))
    expect((await unwrap(feishu.state())).history[0].status).toBe('cancelled')
    expect(send).not.toHaveBeenCalled()
  } finally {
    decrypt.mockRestore()
  }
})
