import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionSummary, ServerHealthSnapshot } from '@shared/api'
import { useAiStore } from './ai.store'
import { useLayoutStore } from './layout.store'
import { useUiStore } from './ui.store'
import { resetServerHealthStoreForTest, useServerHealthStore } from './server-health.store'

function makeConn(overrides: Partial<ConnectionSummary> = {}): ConnectionSummary {
  return {
    id: 'ssh-1',
    name: '非常长的生产大模型推理服务器主机名称测试超过四十字符边界截断校验',
    type: 'ssh',
    host: '10.0.0.10',
    port: 22,
    username: 'ops',
    database: '',
    filePath: '',
    mongoUri: '',
    env: 'prod',
    group: '',
    readonly: false,
    tlsMode: 'disable',
    tlsCa: '',
    hostKeyFingerprint: 'SHA256:abc',
    hasSecret: true,
    hasPrivateKey: false,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-25T00:00:00.000Z',
    ...overrides
  }
}

function makeSnap(overrides: Partial<ServerHealthSnapshot> = {}): ServerHealthSnapshot {
  return {
    connectionId: 'ssh-1',
    connectionName: 'prod-node',
    env: 'prod',
    targetRevision: '2026-12-25T00:00:00.000Z',
    collectedAt: Date.now(),
    durationMs: 100,
    ok: true,
    degraded: false,
    pythonAvailable: true,
    overallStatus: 'healthy',
    requestedSections: ['cpu', 'gpu', 'memory', 'disk', 'network', 'process'],
    missing: [],
    anomalies: [],
    evidenceRef: 'health:11111111-1111-4111-8111-111111111111',
    untrusted: true,
    suspicious: false,
    summary: 'CPU 20%，内存 40%',
    ...overrides
  }
}

describe('118 server-health.store 链式轮询、主动取消不计失败与三大联动', () => {
  const snapshotApi = vi.fn()
  const historyApi = vi.fn()
  const cancelApi = vi.fn()
  const listConnApi = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    resetServerHealthStoreForTest()
    snapshotApi.mockReset()
    historyApi.mockReset().mockResolvedValue({
      connectionId: 'ssh-1',
      connectionName: 'prod-node',
      targetRevision: '2026-12-25T00:00:00.000Z',
      windowMinutes: 30,
      sampleCount: 1,
      updatedAt: Date.now(),
      stale: false,
      stats: {
        cpuAvg: 20, cpuMax: 20, load1Max: 0.5, memoryAvg: 40, memoryMax: 40,
        diskMaxUsedPercent: 50, diskMaxInodePercent: 20, netPeakRxBps: 100, netPeakTxBps: 100,
        gpuAvgUtilPercent: null, gpuMaxVramPercent: null, gpuMaxTempC: null
      },
      points: [],
      summary: '近 30 分钟共 1 个采样点'
    })
    cancelApi.mockReset().mockResolvedValue(undefined)
    listConnApi.mockReset().mockResolvedValue([makeConn()])

    ;(globalThis as unknown as { window: unknown }).window = {
      api: {
        serverHealth: {
          snapshot: snapshotApi,
          history: historyApi,
          cancel: cancelApi
        },
        connections: {
          list: listConnApi
        }
      }
    }
    useAiStore.setState({ drafts: { copilot: '', agent: '' }, streaming: { copilot: false, agent: false }, starting: false })
  })

  afterEach(() => {
    resetServerHealthStoreForTest()
    vi.useRealTimers()
  })

  it('默认关闭自动刷新，选中主机采 1 次；开启后用链式 setTimeout；主动 cancel 不计入连续失败 3 次暂停', async () => {
    snapshotApi.mockResolvedValue(makeSnap())
    const store = useServerHealthStore.getState()
    expect(store.intervalMs).toBe(0)
    store.mount()
    await store.selectHost('ssh-1')
    expect(snapshotApi).toHaveBeenCalledTimes(1)

    // 开启 5s 链式轮询
    useServerHealthStore.getState().setIntervalMs(5000)
    await vi.advanceTimersByTimeAsync(5000)
    expect(snapshotApi).toHaveBeenCalledTimes(2)

    // 主动取消抛出 AbortError，不计入 consecutiveFailures
    snapshotApi.mockRejectedValueOnce(Object.assign(new Error('服务器状态采集已取消'), { name: 'AbortError' }))
    await vi.advanceTimersByTimeAsync(5000)
    expect(useServerHealthStore.getState().consecutiveFailures).toBe(0)
    expect(useServerHealthStore.getState().intervalMs).toBe(5000)

    // 连续 3 次真实失败后自动暂停轮询
    snapshotApi.mockRejectedValue(new Error('连接超时'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(useServerHealthStore.getState().consecutiveFailures).toBe(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(useServerHealthStore.getState().consecutiveFailures).toBe(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(useServerHealthStore.getState().consecutiveFailures).toBe(3)
    expect(useServerHealthStore.getState().intervalMs).toBe(0)
    expect(useServerHealthStore.getState().pausedReason).toBe('failures')

    // 连续 3 次返回 snapshot.ok === false（非抛错）同样累加失败并自动暂停轮询
    useServerHealthStore.getState().setIntervalMs(5000)
    snapshotApi.mockResolvedValue(makeSnap({ ok: false, overallStatus: 'unavailable', summary: '全部维度不可用' }))
    await vi.advanceTimersByTimeAsync(5000)
    expect(useServerHealthStore.getState().consecutiveFailures).toBe(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(useServerHealthStore.getState().consecutiveFailures).toBe(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(useServerHealthStore.getState().consecutiveFailures).toBe(3)
    expect(useServerHealthStore.getState().intervalMs).toBe(0)
    expect(useServerHealthStore.getState().pausedReason).toBe('failures')
  })

  it('页面隐藏暂停并取消在途采集；三大联动正确预填、截断 40 字符并诚实提示 GPU/inode 告警边界', async () => {
    const conn = makeConn()
    snapshotApi.mockResolvedValue(
      makeSnap({
        anomalies: [
          {
            id: 'gpu-temp-0',
            section: 'gpu',
            severity: 'warning',
            title: 'GPU #0 温度偏高',
            detail: '86℃',
            alertUnsupportedHint: '一期告警规则仅支持 4 项基础主机指标，GPU 温度暂不支持告警阈值'
          }
        ]
      })
    )
    useServerHealthStore.getState().mount()
    await useServerHealthStore.getState().selectHost('ssh-1')
    useServerHealthStore.getState().setIntervalMs(10000)

    useServerHealthStore.getState().setVisible(false)
    expect(cancelApi).toHaveBeenCalledWith({ connectionId: 'ssh-1' })
    expect(useServerHealthStore.getState().pausedReason).toBe('hidden')

    // 让 Agent 分析：核对 updatedAt 后交接且不覆盖已有草稿
    const ok = await useServerHealthStore.getState().handoffToAgent()
    expect(ok).toBe(true)
    expect(useAiStore.getState().taskScope.targets).toEqual([{ id: 'ssh-1', updatedAt: conn.updatedAt }])
    expect(useAiStore.getState().drafts.agent).toContain('<server-health-evidence>')
    expect(useLayoutStore.getState().aiCollapsed).toBe(false)

    // 再次点击不会覆盖已有草稿
    const blocked = await useServerHealthStore.getState().handoffToAgent()
    expect(blocked).toBe(false)
    expect(useServerHealthStore.getState().notice).toContain('未覆盖')

    // 创建定时巡检预填名截断 <= 40
    useServerHealthStore.getState().openCreateScheduled(conn)
    const schedDest = useUiStore.getState().destination
    expect(schedDest?.view).toBe('scheduled')
    expect(schedDest?.section).toBe('prefill')
    if (schedDest?.view === 'scheduled' && schedDest.section === 'prefill') {
      expect(schedDest.prefill.name.length).toBeLessThanOrEqual(40)
      expect(schedDest.prefill.templateId).toBe('ssh-host-metrics')
    }

    // 设置告警阈值：预填名 <= 40 且保留 GPU 暂不支持提示
    useServerHealthStore.getState().openCreateAlert(conn)
    const alertDest = useUiStore.getState().destination
    expect(alertDest?.view).toBe('alerts')
    expect(alertDest?.section).toBe('prefill')
    if (alertDest?.view === 'alerts' && alertDest.section === 'prefill') {
      expect(alertDest.prefill.name.length).toBeLessThanOrEqual(40)
      expect(alertDest.prefill.unsupportedHint).toContain('GPU')
    }
  })
})
