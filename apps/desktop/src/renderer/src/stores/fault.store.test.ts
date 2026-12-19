import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FaultEventDetail, FaultRecoveryPreview } from '@shared/api'
import { useFaultStore } from './fault.store'

const api = {
  listEvents: vi.fn(),
  listPolicies: vi.fn(),
  detail: vi.fn(),
  create: vi.fn(),
  diagnose: vi.fn(),
  prepareRecover: vi.fn(),
  executeRecover: vi.fn(),
  stop: vi.fn(),
  savePolicy: vi.fn(),
  removePolicy: vi.fn(),
  onEvent: vi.fn()
}

function event(overrides: Partial<FaultEventDetail> = {}): FaultEventDetail {
  return {
    id: 'e1',
    connectionId: 'c1',
    connectionName: '主机',
    env: 'test',
    source: 'manual',
    status: 'open',
    severity: 'info',
    title: '容器 app 健康异常',
    targetContainerId: 'abc',
    targetContainerName: 'app',
    project: 'shop',
    policyId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    conclusion: '',
    evidence: [],
    findings: [],
    timeline: [],
    plan: null,
    verification: {
      windowMs: 10_000,
      intervalMs: 1_000,
      attempts: 0,
      lastProbeAt: null,
      result: null,
      detail: ''
    },
    approvalId: null,
    handover: null,
    autoRecovered: false,
    ...overrides
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.resetAllMocks()
  api.listEvents.mockResolvedValue([])
  api.listPolicies.mockResolvedValue([])
  api.onEvent.mockReturnValue(() => {})
  vi.stubGlobal('window', { api: { fault: api } })
  useFaultStore.setState(useFaultStore.getInitialState())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('087 建立 open 事件后按选项诊断，默认关闭主机排查', async () => {
  api.create.mockResolvedValue(event({ id: 'new', status: 'open' }))
  api.diagnose.mockResolvedValue(event({ id: 'new', status: 'waiting-confirm' }))
  const store = useFaultStore.getState

  const created = await store().create({
    connectionId: 'c1',
    containerId: 'abc',
    source: 'manual'
  })
  expect(created?.id).toBe('new')
  await vi.waitFor(() => {
    expect(api.diagnose).toHaveBeenCalledWith({
      eventId: 'new',
      runDiagnosisPlaybook: false
    })
    expect(store().detail?.status).toBe('waiting-confirm')
    expect(store().notice).toBe('诊断完成，请核对证据和恢复方案')
    expect(store().busy).toBe(false)
  })
})

it('087 命中已有处理中事件只查看，不重复诊断', async () => {
  api.create.mockResolvedValue(event({ id: 'existing', status: 'waiting-confirm' }))
  const store = useFaultStore.getState

  const created = await store().create({
    connectionId: 'c1',
    containerId: 'abc',
    source: 'manual'
  }, true)
  expect(created?.id).toBe('existing')
  expect(api.diagnose).not.toHaveBeenCalled()
  expect(store().selectedId).toBe('existing')
  expect(store().detail?.id).toBe('existing')
  expect(store().notice).toBe('已打开已有事件，保留原诊断和处理进度')
  expect(store().busy).toBe(false)
})

it('087 建立期间切换事件不串用新事件目标或提示', async () => {
  const pending = deferred<FaultEventDetail>()
  api.create.mockReturnValue(pending.promise)
  api.detail.mockResolvedValue(event({ id: 'other', status: 'waiting-confirm' }))
  const store = useFaultStore.getState

  const creating = store().create({
    connectionId: 'c1',
    containerId: 'abc',
    source: 'manual'
  }, true)
  await store().select('other')
  pending.resolve(event({ id: 'new', status: 'open' }))
  await creating

  expect(store().selectedId).toBe('other')
  expect(store().detail?.id).toBe('other')
  expect(store().preview).toBeNull()
  expect(store().notice).toBeNull()
  expect(store().error).toBeNull()
  expect(api.diagnose).not.toHaveBeenCalled()
  expect(store().busy).toBe(false)
})

it('087 诊断期间切换事件，迟到的诊断结果与完成提示不覆盖当前事件', async () => {
  const pending = deferred<FaultEventDetail>()
  api.detail.mockResolvedValueOnce(event({ id: 'a', status: 'open' }))
  api.diagnose.mockReturnValue(pending.promise)
  const store = useFaultStore.getState

  await store().select('a')
  const diagnosing = store().diagnose(true)
  api.detail.mockResolvedValue(event({ id: 'b', status: 'waiting-confirm' }))
  await store().select('b')
  pending.resolve(event({ id: 'a', status: 'waiting-confirm' }))
  await diagnosing

  expect(store().selectedId).toBe('b')
  expect(store().detail?.id).toBe('b')
  expect(store().notice).toBeNull()
  expect(store().error).toBeNull()
  expect(store().busy).toBe(false)
})

it('087 诊断失败不提示确认恢复', async () => {
  api.detail.mockResolvedValue(event({ id: 'a', status: 'open' }))
  api.diagnose.mockResolvedValue(event({
    id: 'a',
    status: 'failed',
    conclusion: '无法连接目标主机',
    handover: '请检查网络与凭据'
  }))
  const store = useFaultStore.getState

  await store().select('a')
  await store().diagnose(true)
  expect(store().detail?.status).toBe('failed')
  expect(store().error).toBe('无法连接目标主机')
  expect(store().notice).toBeNull()

  api.diagnose.mockRejectedValue(new Error('网络已断开'))
  api.detail.mockResolvedValue(event({ id: 'a', status: 'open' }))
  await store().select('a')
  await store().diagnose(true)
  expect(store().error).toBe('网络已断开')
  expect(store().notice).toBeNull()
})

it('087 预览和停止返回前切换事件，不串用预览或完成提示', async () => {
  const previewPending = deferred<FaultRecoveryPreview>()
  api.detail.mockResolvedValue(event({ id: 'a', status: 'waiting-confirm' }))
  api.prepareRecover.mockReturnValue(previewPending.promise)
  const store = useFaultStore.getState

  await store().select('a')
  const preparing = store().prepare()
  api.detail.mockResolvedValue(event({ id: 'b', status: 'waiting-confirm' }))
  await store().select('b')
  previewPending.resolve({
    previewId: 'p1',
    expiresAt: '2026-01-01T00:01:00.000Z',
    connectionId: 'c1',
    connectionName: '主机',
    env: 'test',
    eventId: 'a',
    plan: {
      action: 'restart',
      containerId: 'abc',
      containerName: 'app',
      policyId: null,
      attempt: 1,
      remainingToday: 3,
      cooldownUntil: null,
      warnings: []
    },
    evidenceHash: 'hash'
  })
  await preparing
  expect(store().preview).toBeNull()
  expect(store().detail?.id).toBe('b')
  expect(store().busy).toBe(false)

  const stopPending = deferred<void>()
  api.stop.mockReturnValue(stopPending.promise)
  const stopping = store().stop('人工接管')
  api.detail.mockResolvedValue(event({ id: 'c', status: 'waiting-confirm' }))
  await store().select('c')
  stopPending.resolve()
  await stopping
  expect(store().selectedId).toBe('c')
  expect(store().detail?.id).toBe('c')
  expect(store().notice).toBeNull()
  expect(store().busy).toBe(false)
})
