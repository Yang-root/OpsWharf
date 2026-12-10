import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaultEventDetail, FaultEventSummary, FaultRecoveryPreview } from '../../../shared/api'
import type { OpsToolOptions } from './tools'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  detail: vi.fn(),
  prepare: vi.fn(),
  execute: vi.fn(),
  wait: vi.fn()
}))

vi.mock('electron', () => {
  const base: Record<string, unknown> = { app: { getPath: () => process.env.TEMP ?? '.' } }
  return new Proxy(base, {
    get: (target, prop) => (prop in target ? target[prop as string] : {})
  })
})

vi.mock('../../services/fault.service', () => ({
  listFaultEvents: mocks.list,
  getFaultEventDetail: mocks.detail,
  prepareFaultRecovery: mocks.prepare,
  executeFaultRecovery: mocks.execute,
  waitForFaultEvent: mocks.wait
}))

import { createOpsTools } from './tools'

const summary: FaultEventSummary = {
  id: 'event-1',
  connectionId: 'conn-ssh',
  connectionName: 'D3 Docker',
  env: 'prod',
  source: 'monitor',
  status: 'waiting-confirm',
  severity: 'warning',
  title: '容器 shop-web-1 健康异常',
  targetContainerId: 'a'.repeat(64),
  targetContainerName: 'shop-web-1',
  project: 'shop',
  policyId: 'policy-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z'
}

const detail: FaultEventDetail = {
  ...summary,
  conclusion: '发现 1 项已确认异常：容器异常退出',
  evidence: [
    {
      id: 'container',
      title: '容器状态',
      source: 'docker',
      status: 'ok',
      collectedAt: '2026-01-01T00:00:00.000Z',
      summary: 'running · Up 1 hour'
    }
  ],
  findings: [
    {
      id: 'container-unstable',
      severity: 'warning',
      kind: 'confirmed',
      title: '容器异常退出或反复重启',
      detail: '重启次数 4，退出码 1',
      evidenceIds: ['container']
    }
  ],
  timeline: [],
  plan: null,
  verification: {
    windowMs: 60_000,
    intervalMs: 3_000,
    attempts: 0,
    lastProbeAt: null,
    result: null,
    detail: ''
  },
  approvalId: null,
  handover: null,
  autoRecovered: false
}

const preview: FaultRecoveryPreview = {
  previewId: 'fault-preview-1',
  expiresAt: '2026-01-01T00:01:00.000Z',
  connectionId: 'conn-ssh',
  connectionName: 'D3 Docker',
  env: 'prod',
  eventId: 'event-1',
  plan: {
    action: 'restart',
    containerId: 'a'.repeat(64),
    containerName: 'shop-web-1',
    policyId: 'policy-1',
    attempt: 1,
    remainingToday: 2,
    cooldownUntil: null,
    warnings: ['容器疑似有状态服务，重启前请确认数据与依赖安全']
  },
  evidenceHash: 'c'.repeat(64)
}

function buildOptions(overrides: Partial<OpsToolOptions> = {}): OpsToolOptions {
  return {
    scope: () => new Set(['conn-ssh']),
    audit: vi.fn(),
    requestApproval: vi.fn(async () => false),
    ...overrides
  }
}

function toolOf(options: OpsToolOptions, name: string) {
  const tool = createOpsTools(options).find((item) => item.name === name)
  if (!tool) throw new Error(`未找到 ${name}`)
  return tool
}

describe('Agent 故障处理工具', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.list.mockResolvedValue([summary])
    mocks.detail.mockResolvedValue(detail)
    mocks.prepare.mockResolvedValue(preview)
    mocks.execute.mockResolvedValue({ ok: true, message: '容器已重启，正在验证服务状态' })
    mocks.wait.mockResolvedValue({
      ...detail,
      status: 'recovered',
      verification: { ...detail.verification, attempts: 3, result: 'recovered', detail: 'HTTP 200' }
    })
  })

  it('ops_fault_list 只返回作用域内事件', async () => {
    const options = buildOptions({ scope: () => new Set(['conn-other']) })
    const result = (await toolOf(options, 'ops_fault_list').handler({})) as Record<string, unknown>
    expect(result.events).toEqual([])
    expect(result.scopeLimited).toBe(true)
  })

  it('ops_fault_detail 在 scope 外拒绝', async () => {
    const options = buildOptions({ scope: () => new Set(['conn-other']) })
    await expect(toolOf(options, 'ops_fault_detail').handler({ eventId: 'event-1' })).rejects.toThrow(
      '范围'
    )
  })

  it('ops_fault_detail 不返回证据原始 detail', async () => {
    const options = buildOptions()
    const result = (await toolOf(options, 'ops_fault_detail').handler({
      eventId: 'event-1'
    })) as Record<string, unknown>
    const evidence = result.evidence as Array<Record<string, unknown>>
    expect(evidence[0]).not.toHaveProperty('detail')
    expect(result.findings).toHaveLength(1)
  })

  it('ops_fault_recover 用户拒绝审批时不执行', async () => {
    const options = buildOptions({ requestApproval: vi.fn(async () => false) })
    await expect(
      toolOf(options, 'ops_fault_recover').handler({ eventId: 'event-1' })
    ).rejects.toThrow('用户拒绝')

    expect(mocks.execute).not.toHaveBeenCalled()
    expect(options.audit).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'ops_fault_recover', approval: 'denied' })
    )
  })

  it('ops_fault_recover 审批通过后执行并返回验证结论', async () => {
    const options = buildOptions({ requestApproval: vi.fn(async () => true) })
    const result = (await toolOf(options, 'ops_fault_recover').handler({
      eventId: 'event-1'
    })) as Record<string, unknown>

    expect(mocks.prepare).toHaveBeenCalledWith({ eventId: 'event-1' })
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'event-1',
        previewId: 'fault-preview-1',
        requireConfirm: true,
        confirmedName: 'D3 Docker'
      })
    )
    expect(result.status).toBe('recovered')
    expect(result.verification).toMatchObject({ result: 'recovered' })
  })

  it('事件不在待确认状态时拒绝恢复', async () => {
    mocks.detail.mockResolvedValue({ ...detail, status: 'open' })
    const options = buildOptions({ requestApproval: vi.fn(async () => true) })
    await expect(
      toolOf(options, 'ops_fault_recover').handler({ eventId: 'event-1' })
    ).rejects.toThrow('需要先完成诊断')
    expect(mocks.prepare).not.toHaveBeenCalled()
  })
})
