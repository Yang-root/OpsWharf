import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FaultEventDetail } from '../../shared/api'
import type { StoredFaultPolicy } from '../services/fault.model'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

import {
  getFaultEvent,
  getStoredFaultPolicyByConnection,
  listFaultEvents,
  listFaultPolicies,
  recoverInterruptedFaults,
  removeFaultPolicy,
  saveFaultEvent,
  saveFaultPolicy,
  updateStoredFaultPolicy
} from './fault.repository'

function detail(
  id: string,
  status: FaultEventDetail['status'] = 'open',
  updatedAt = '2026-01-01T00:00:00.000Z'
): FaultEventDetail {
  return {
    id,
    connectionId: 'conn-ssh-1',
    connectionName: 'D3 Docker',
    env: 'test',
    source: 'manual',
    status,
    severity: 'warning',
    title: `事件 ${id}`,
    targetContainerId: 'abc123',
    targetContainerName: 'app-1',
    project: 'shop',
    policyId: null,
    createdAt: updatedAt,
    updatedAt,
    conclusion: '',
    evidence: [],
    findings: [],
    timeline: [
      {
        id: 'diagnose',
        label: '采集证据',
        status: status === 'diagnosing' ? 'running' : 'succeeded',
        startedAt: updatedAt,
        finishedAt: status === 'diagnosing' ? null : updatedAt,
        detail: ''
      }
    ],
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
}

function policy(overrides: Partial<StoredFaultPolicy> = {}): StoredFaultPolicy {
  return {
    id: 'policy-1',
    connectionId: 'conn-ssh-1',
    connectionName: 'D3 Docker',
    env: 'test',
    enabled: true,
    targets: [{ containerId: 'abc123', containerName: 'app-1' }],
    health: { type: 'compose', intervalSec: 30, failureThreshold: 3, windowSec: 60, pollSec: 3 },
    autoRecover: false,
    cooldownMin: 10,
    maxPerDay: 3,
    prodAutoConfirmedAt: null,
    lastTriggeredAt: null,
    usedToday: 0,
    updatedAt: '2026-01-01T00:00:00.000Z',
    counterDate: '2026-01-01',
    ...overrides
  }
}

beforeAll(async () => {
  paths.userData = await mkdtemp(join(tmpdir(), 'opswharf-fault-'))
})

afterAll(async () => {
  await rm(paths.userData, { recursive: true, force: true })
})

describe('fault.repository 事件', () => {
  it('保存、查询与读取详情', async () => {
    await saveFaultEvent(detail('e1', 'open', '2026-01-01T01:00:00.000Z'))
    await saveFaultEvent(detail('e2', 'recovered', '2026-01-01T02:00:00.000Z'))

    const list = await listFaultEvents({ limit: 10 })
    expect(list.map((item) => item.id)).toEqual(['e1', 'e2'])
    expect((await getFaultEvent('e2'))?.status).toBe('recovered')
    expect(await getFaultEvent('missing')).toBeNull()
  })

  it('按连接和状态过滤', async () => {
    expect(await listFaultEvents({ connectionId: 'conn-ssh-1', status: 'open' })).toHaveLength(1)
    expect(await listFaultEvents({ connectionId: 'other' })).toHaveLength(0)
  })

  it('列表最多显示 200 条且优先保留进行中事件', async () => {
    for (let i = 0; i < 205; i++) {
      const status = i < 5 ? 'open' : 'recovered'
      await saveFaultEvent(
        detail(`bulk-${i}`, status, `2026-02-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`)
      )
    }
    const list = await listFaultEvents({ limit: 500 })
    expect(list).toHaveLength(200)
    for (let i = 0; i < 5; i++) {
      expect(list.some((item) => item.id === `bulk-${i}`)).toBe(true)
    }
  }, 20_000)

  it('启动恢复把执行中事件改为 interrupted', async () => {
    await saveFaultEvent(detail('running-1', 'verifying', '2026-03-01T00:00:00.000Z'))
    expect(await recoverInterruptedFaults()).toBeGreaterThanOrEqual(1)
    const record = await getFaultEvent('running-1')
    expect(record?.status).toBe('interrupted')
    expect(record?.handover).toContain('中断')
  })

  it('201 个活动事件均可读取，按容器去重先筛选再截断', async () => {
    const file = join(paths.userData, 'fault-events.json')
    const active = Array.from({length: 201}, (_,i) => ({
      ...detail('active-' + i), targetContainerId: 'container-' + i
    }))
    await writeFile(file, JSON.stringify(active))
    await saveFaultEvent(detail('latest', 'recovered'))
    for (const row of active) expect((await getFaultEvent(row.id))?.status).toBe('open')
    const matches = await listFaultEvents({ connectionId: 'conn-ssh-1', targetContainerId: 'container-200', limit: 1 })
    expect(await listFaultEvents({includeAllActive:true,limit:1})).toHaveLength(202)
    expect(matches[0]?.id).toBe('active-200')
    expect((await getFaultEvent('latest'))?.status).toBe('recovered')
  }, 15000)

  it('损坏的历史不能被新事件覆盖', async () => {
    const file = join(paths.userData, 'fault-events.json')
    for (const bad of ['[', '{}', '[{}]', JSON.stringify([detail('same'),detail('same')])]) {
      await writeFile(file, bad)
      await expect(saveFaultEvent(detail('new'))).rejects.toThrow()
      expect(await readFile(file,'utf8')).toBe(bad)
    }
    await writeFile(file,'[]')
  })
})

describe('fault.repository 策略', () => {
  it('按连接唯一保存，并在列表隐藏计数日期', async () => {
    await saveFaultPolicy(policy())
    await saveFaultPolicy(policy({ id: 'policy-2', connectionName: 'D3 Docker 2' }))

    const stored = await getStoredFaultPolicyByConnection('conn-ssh-1')
    expect(stored?.id).toBe('policy-2')

    const list = await listFaultPolicies()
    expect(list).toHaveLength(1)
    expect('counterDate' in list[0]).toBe(false)
  })

  it('更新计数与删除策略', async () => {
    const stored = await getStoredFaultPolicyByConnection('conn-ssh-1')
    if (!stored) throw new Error('missing policy')
    await updateStoredFaultPolicy({ ...stored, usedToday: 2 })
    expect((await getStoredFaultPolicyByConnection('conn-ssh-1'))?.usedToday).toBe(2)

    await removeFaultPolicy(stored.id)
    expect(await listFaultPolicies()).toHaveLength(0)
    await expect(removeFaultPolicy(stored.id)).rejects.toThrow('策略不存在')
  })
})
