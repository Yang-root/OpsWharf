import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmDeployPlan } from '../../shared/api'

const state = vi.hoisted(() => ({
  userData: '',
  secrets: new Map<string, string>(),
  conn: {
    id: 'ssh-llm',
    name: 'gpu-box',
    type: 'ssh' as const,
    env: 'prod' as const,
    host: '10.0.0.10',
    port: 22,
    username: 'ops',
    hostKeyFingerprint: 'SHA256:abc',
    updatedAt: 'rev-1'
  },
  invoke: vi.fn(),
  openTunnel: vi.fn(),
  closeTunnel: vi.fn(),
  tunnelActive: vi.fn(() => true),
  aiStop: vi.fn(),
  aiDeferReload: vi.fn(),
  aiStatus: vi.fn(async () => ({ state: 'ready', configured: true, version: '0.2', provider: 'my-vllm', model: 'qwen', error: null, imageInput: false }))
}))

vi.mock('electron', () => ({
  app: { getPath: () => state.userData },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8')
  }
}))

vi.mock('../models/secret.store', () => ({
  setSecret: async (id: string, val: string) => { state.secrets.set(id, val) },
  getSecret: async (id: string) => state.secrets.get(id) ?? null,
  removeSecret: async (id: string) => { state.secrets.delete(id) },
  listSecretIds: async () => new Set(state.secrets.keys()),
  updateSecrets: async (changes: [string, string | null][]) => {
    for (const [id, v] of changes) {
      if (v === null) state.secrets.delete(id)
      else state.secrets.set(id, v)
    }
    return new Set(state.secrets.keys())
  }
}))

vi.mock('./ssh.service', () => ({
  resolveSshTarget: async (id: string, rev?: string) => {
    if (id !== state.conn.id || (rev && rev !== state.conn.updatedAt)) {
      throw new Error('目标连接修订已变化')
    }
    return { connection: { ...state.conn }, target: {} }
  }
}))

vi.mock('../connectors/llm-deploy.connector', () => ({
  invokeLlmHostTemplate: (...args: unknown[]) => state.invoke(...args)
}))

vi.mock('./tunnel.service', () => ({
  openManagedTunnel: (...args: unknown[]) => state.openTunnel(...args),
  closeManagedTunnel: (...args: unknown[]) => state.closeTunnel(...args),
  isManagedTunnelActive: () => state.tunnelActive()
}))

vi.mock('../ai/engine', () => ({
  aiEngine: {
    getStatus: () => state.aiStatus(),
    stop: () => state.aiStop(),
    deferModelReload: () => state.aiDeferReload()
  }
}))

import {
  applyLlmDeploy,
  clearPendingLlmPlans,
  planLlmDeploy,
  registerLlmProvider,
  rollbackLlmDeploy,
  stopLlmDeploy,
  uninstallLlmDeploy
} from './llm-deploy.service'
import {
  getLlmDeployRecord,
  recoverInterruptedLlmDeployments,
  saveLlmDeployRecord
} from '../models/llm-deploy.repository'
import { llmSecretId } from './llm-deploy.model'
import { readAiModelSettings } from '../models/ai-model-settings.store'
import { aiModelSettingsService } from './ai-model-settings.service'

const healthyProbeData = {
  host: { os: 'ubuntu', version: '22.04', arch: 'x86_64', kernel: '6.8', cpuCount: 8, memoryAvailableKiB: 16_000_000, homeWritable: true, pythonVersion: '3.10' },
  docker: { cliInstalled: true, daemonVersion: '27.4.0', nvidiaRuntime: true },
  gpu: { count: 1, devices: [{ index: 0, name: 'A10', driverVersion: '550.54', memoryTotalMiB: 24576, memoryFreeMiB: 22000 }] },
  toolkit: { installed: true, cdiConfigured: true },
  disk: { path: '/home/ops/.opswharf-llm', freeKiB: 100 * 1_048_576, writable: true },
  port: { port: 8000, state: 'not_listening' },
  network: { checked: true, endpoint: 'https://huggingface.co', reachable: true },
  offlineDir: { checked: false, path: null, exists: null, valid: null, reason: null }
}

const okDeployData = {
  status: 'succeeded',
  healthStatus: 'passed',
  verified: true,
  verify: {
    containerRunning: true,
    modelsEndpointOk: true,
    expectedModelPresent: true,
    inferenceOk: true,
    latencyMs: 120,
    sampleOutputPreview: 'OK'
  }
}

describe('117 大模型部署服务核心流程与安全边界', () => {
  let signal: AbortSignal

  beforeEach(() => {
    state.userData = mkdtempSync(join(tmpdir(), 'opswharf-llm-test-'))
    state.secrets.clear()
    state.conn.updatedAt = 'rev-1'
    clearPendingLlmPlans()
    vi.clearAllMocks()
    signal = new AbortController().signal
    state.openTunnel.mockResolvedValue({
      id: 'tunnel-1',
      connectionId: 'ssh-llm',
      connectionName: 'gpu-box',
      remoteHost: '127.0.0.1',
      remotePort: 8000,
      localPort: 18000,
      createdAt: Date.now()
    })
    state.closeTunnel.mockResolvedValue(true)
  })

  afterEach(() => {
    rmSync(state.userData, { recursive: true, force: true })
  })

  async function makePlan(overrides: Record<string, unknown> = {}): Promise<LlmDeployPlan> {
    state.invoke.mockResolvedValueOnce({ data: healthyProbeData, suspicious: false })
    return planLlmDeploy(
      {
        connectionId: 'ssh-llm',
        serviceName: 'qwen-svc',
        framework: 'vllm',
        model: 'Qwen/Qwen2.5-7B-Instruct',
        servedModelName: 'qwen',
        modelSource: 'huggingface',
        port: 8000,
        ...overrides
      },
      'rev-1',
      signal
    )
  }

  it('单次消费计划防重放、vLLM 生成 sk-ow- 加密密钥、接入 059 且更新活跃提供商不杀引擎', async () => {
    const plan = await makePlan()
    state.invoke.mockResolvedValueOnce({ data: okDeployData, suspicious: false })
    const approve = vi.fn(async () => true)
    const receipt = await applyLlmDeploy({
      connectionId: 'ssh-llm',
      revision: 'rev-1',
      planId: plan.planId,
      planHash: plan.planHash,
      signal,
      check: () => {},
      approve
    })
    expect(receipt).toMatchObject({ status: 'succeeded', deployStatus: 'succeeded', healthStatus: 'passed', verified: true })
    const storedKey = state.secrets.get(llmSecretId(receipt.deployId))
    expect(storedKey).toMatch(/^sk-ow-[A-Za-z0-9_-]{20,}$/)
    // 计划已单次消费，禁止二次重放
    await expect(
      applyLlmDeploy({
        connectionId: 'ssh-llm',
        revision: 'rev-1',
        planId: plan.planId,
        planHash: plan.planHash,
        signal,
        check: () => {},
        approve
      })
    ).rejects.toThrow('计划无效')

    // 禁止 activate=true 无 moduleAdmin
    await expect(
      registerLlmProvider(
        { connectionId: 'ssh-llm', deployId: receipt.deployId, providerId: 'my-vllm', activate: true },
        { connectionId: 'ssh-llm', revision: 'rev-1', signal, check: () => {}, approve, moduleAdmin: false }
      )
    ).rejects.toThrow('moduleAdmin')

    // 禁止 direct 模式
    await expect(
      registerLlmProvider(
        { connectionId: 'ssh-llm', deployId: receipt.deployId, providerId: 'my-vllm', endpointMode: 'direct' },
        { connectionId: 'ssh-llm', revision: 'rev-1', signal, check: () => {}, approve, moduleAdmin: true }
      )
    ).rejects.toThrow('tunnel')

    // 禁止覆盖内置预设或非受管提供商
    await aiModelSettingsService.saveProvider({
      providerId: 'other-custom',
      label: 'Existing',
      api: 'openai-completions',
      baseURL: 'https://api.example.com/v1',
      models: [{ id: 'm1', input: ['text'] }],
      apiKey: 'sk-existing-1234567890'
    })
    await expect(
      registerLlmProvider(
        { connectionId: 'ssh-llm', deployId: receipt.deployId, providerId: 'other-custom' },
        { connectionId: 'ssh-llm', revision: 'rev-1', signal, check: () => {}, approve, moduleAdmin: true }
      )
    ).rejects.toThrow('非本部署受管')

    // 首次受控接入并激活（高危确认）
    const reg = await registerLlmProvider(
      { connectionId: 'ssh-llm', deployId: receipt.deployId, providerId: 'my-vllm', activate: true },
      { connectionId: 'ssh-llm', revision: 'rev-1', signal, check: () => {}, approve, moduleAdmin: true }
    )
    expect(reg).toMatchObject({
      status: 'succeeded',
      deployStatus: 'succeeded',
      verified: true,
      endpointMode: 'tunnel',
      baseURL: 'http://127.0.0.1:18000/v1',
      activated: true,
      effective: 'next_start'
    })
    expect(JSON.stringify(reg)).not.toContain(storedKey!)
    expect(state.aiStop).not.toHaveBeenCalled()
    expect(state.aiDeferReload).toHaveBeenCalled()

    // 再次更新已激活的本受管提供商并换端口：必须回收旧 managedTunnelId，严禁同步 stopIfRunning()，必须走 deferModelReload()
    state.aiStop.mockClear()
    state.aiDeferReload.mockClear()
    state.closeTunnel.mockClear()
    state.openTunnel.mockResolvedValueOnce({
      id: 'tunnel-2',
      connectionId: 'ssh-llm',
      connectionName: 'gpu-box',
      remoteHost: '127.0.0.1',
      remotePort: 8000,
      localPort: 18001,
      createdAt: Date.now()
    })
    const reg2 = await registerLlmProvider(
      { connectionId: 'ssh-llm', deployId: receipt.deployId, providerId: 'my-vllm', label: 'Updated vLLM', localTunnelPort: 18001 },
      { connectionId: 'ssh-llm', revision: 'rev-1', signal, check: () => {}, approve, moduleAdmin: true }
    )
    expect(reg2).toMatchObject({ status: 'succeeded', tunnelId: 'tunnel-2', baseURL: 'http://127.0.0.1:18001/v1' })
    expect(state.closeTunnel).toHaveBeenCalledWith('tunnel-1')
    expect(state.aiStop).not.toHaveBeenCalled()
    expect(state.aiDeferReload).toHaveBeenCalledTimes(1)
    const settings = await readAiModelSettings()
    expect(settings.active?.providerId).toBe('my-vllm')

    // stop 同步回收最新托管隧道 tunnel-2 且返回 status=succeeded + deployStatus=stopped + verified=true
    state.closeTunnel.mockClear()
    state.invoke.mockResolvedValueOnce({ data: { status: 'succeeded', verified: true, portReleased: true }, suspicious: false })
    const stopped = await stopLlmDeploy(receipt.deployId, {
      connectionId: 'ssh-llm',
      revision: 'rev-1',
      signal,
      check: () => {},
      approve
    })
    expect(stopped).toMatchObject({ status: 'succeeded', deployStatus: 'stopped', verified: true, tunnelClosed: true })
    expect(approve).toHaveBeenLastCalledWith(expect.objectContaining({ highRisk: true }))
    expect(state.closeTunnel).toHaveBeenCalledWith('tunnel-2')

    // uninstall 移除容器、清除密钥并提示已关联的 059 提供商
    state.invoke.mockResolvedValueOnce({
      data: { status: 'succeeded', verified: true, containerRemoved: true, weightsPurged: true },
      suspicious: false
    })
    const removed = await uninstallLlmDeploy(receipt.deployId, true, {
      connectionId: 'ssh-llm',
      revision: 'rev-1',
      signal,
      check: () => {},
      approve
    })
    expect(removed).toMatchObject({
      status: 'succeeded',
      deployStatus: 'uninstalled',
      verified: true,
      weightsPurged: true
    })
    expect(removed.linkedProviderNotice).toContain('my-vllm')
    expect(state.secrets.has(llmSecretId(receipt.deployId))).toBe(false)
  })

  it('确认失败（非 manual_takeover）立即清理孤儿密钥；超时/断连转 manual_takeover 保留现场不重放', async () => {
    // 1) 确认失败 -> 删孤儿密钥
    const p1 = await makePlan()
    state.invoke.mockResolvedValueOnce({
      data: { status: 'failed', healthStatus: 'failed', healthFailureConfirmed: true, error: '健康检查失败' },
      suspicious: false
    })
    const r1 = await applyLlmDeploy({
      connectionId: 'ssh-llm',
      revision: 'rev-1',
      planId: p1.planId,
      planHash: p1.planHash,
      signal,
      check: () => {},
      approve: async () => true
    })
    expect(r1).toMatchObject({ status: 'failed', deployStatus: 'failed', verified: false })
    expect(state.secrets.has(llmSecretId(r1.deployId))).toBe(false)

    // 2) 连接中断 -> manual_takeover，保留密钥供核对，不自动重放
    const p2 = await makePlan()
    state.invoke.mockRejectedValueOnce(new Error('SSH 断连'))
    const r2 = await applyLlmDeploy({
      connectionId: 'ssh-llm',
      revision: 'rev-1',
      planId: p2.planId,
      planHash: p2.planHash,
      signal,
      check: () => {},
      approve: async () => true
    })
    expect(r2).toMatchObject({ status: 'manual_takeover', deployStatus: 'manual_takeover', verified: false })
    expect(state.secrets.has(llmSecretId(r2.deployId))).toBe(true)
  })

  it('锁内并发版本号变化阻断执行；手动回滚严格校验前置条件并保留原失败记录', async () => {
    // 先成功部署 v1
    const p1 = await makePlan()
    state.invoke.mockResolvedValueOnce({ data: okDeployData, suspicious: false })
    const v1 = await applyLlmDeploy({
      connectionId: 'ssh-llm',
      revision: 'rev-1',
      planId: p1.planId,
      planHash: p1.planHash,
      signal,
      check: () => {},
      approve: async () => true
    })
    expect(v1.version).toBe(1)

    // 生成两份针对 v2 的并发计划
    const p2a = await makePlan()
    const p2b = await makePlan()
    expect(p2a.version).toBe(2)
    expect(p2b.version).toBe(2)

    // p2a 失败落盘为 v2
    state.invoke.mockResolvedValueOnce({
      data: { status: 'failed', healthStatus: 'failed', healthFailureConfirmed: true },
      suspicious: false
    })
    const v2 = await applyLlmDeploy({
      connectionId: 'ssh-llm',
      revision: 'rev-1',
      planId: p2a.planId,
      planHash: p2a.planHash,
      signal,
      check: () => {},
      approve: async () => true
    })
    expect(v2.status).toBe('failed')

    // p2b 的预期版本仍是 v2，锁内检测到 nextVersion=3 必须拒绝
    await expect(
      applyLlmDeploy({
        connectionId: 'ssh-llm',
        revision: 'rev-1',
        planId: p2b.planId,
        planHash: p2b.planHash,
        signal,
        check: () => {},
        approve: async () => true
      })
    ).rejects.toThrow('版本号已变化')

    // 手动回滚 v2 -> v1，新建 v3 并关联 recovery，原 v2 保持 failed
    state.invoke.mockResolvedValueOnce({ data: okDeployData, suspicious: false })
    const rb = await rollbackLlmDeploy(v2.deployId, 1, {
      connectionId: 'ssh-llm',
      revision: 'rev-1',
      signal,
      check: () => {},
      approve: async () => true
    })
    expect(rb).toMatchObject({ version: 3, status: 'succeeded', healthStatus: 'passed', rollbackOf: v2.deployId })
    const orig = await getLlmDeployRecord(v2.deployId)
    expect(orig?.deployStatus).toBe('failed')
    expect(orig?.recovery?.status).toBe('rolled_back')
  })

  it('应用重启恢复：将残留 running 记录收敛为 interrupted + manual_takeover', async () => {
    const plan = await makePlan()
    await saveLlmDeployRecord({
      id: 'running-1',
      connectionId: 'ssh-llm',
      connectionName: 'gpu-box',
      env: 'prod',
      targetRevision: 'rev-1',
      serviceName: plan.serviceName,
      containerName: 'opswharf-llm-qwen-svc',
      version: 1,
      specHash: 'h',
      planId: plan.planId,
      planHash: plan.planHash,
      approvalId: 'a1',
      spec: {
        serviceName: 'qwen-svc',
        framework: 'vllm',
        accelerator: 'gpu',
        image: plan.image,
        customImage: false,
        model: plan.model,
        servedModelName: plan.servedModelName,
        modelSource: 'huggingface',
        modelCacheRoot: '$HOME/.opswharf-llm',
        port: 8000,
        bindHost: '127.0.0.1',
        params: { tensorParallelSize: 1, shmSizeGiB: 2 },
        startupTimeoutSec: 300
      },
      deployStatus: 'running',
      healthStatus: 'skipped',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
      summary: 'running'
    })
    expect(await recoverInterruptedLlmDeployments()).toBe(1)
    const after = await getLlmDeployRecord('running-1')
    expect(after?.deployStatus).toBe('interrupted')
    expect(after?.recovery?.status).toBe('manual_takeover')
  })
})
