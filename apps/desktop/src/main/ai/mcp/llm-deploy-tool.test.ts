import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOpsTools } from './tools'
import { normalizePolicy } from '../governance.model'
import { acpToolFailure } from '../agent-task/acp-outcome'
import type { LlmDeployPlan, LlmDeployReceipt } from '../../../shared/api'

const mock = vi.hoisted(() => ({
  userData: '',
  secrets: new Map<string, string>(),
  invoke: vi.fn(),
  approve: vi.fn(),
  audit: vi.fn(),
  openTunnel: vi.fn(),
  closeTunnel: vi.fn(),
  signal: new AbortController().signal,
  writeBlock: null as string | null,
  deniedTools: [] as string[],
  moduleAdmin: false
}))

vi.mock('electron', () => ({
  app: { getPath: () => mock.userData },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8')
  }
}))

vi.mock('../../models/secret.store', () => ({
  setSecret: async (id: string, val: string) => { mock.secrets.set(id, val) },
  getSecret: async (id: string) => mock.secrets.get(id) ?? null,
  removeSecret: async (id: string) => { mock.secrets.delete(id) },
  listSecretIds: async () => new Set(mock.secrets.keys())
}))

vi.mock('../../services/ssh.service', () => ({
  resolveSshTarget: async () => ({
    connection: {
      id: 'ssh-1',
      name: 'prod-gpu',
      type: 'ssh',
      env: 'prod',
      host: '10.0.1.5',
      port: 22,
      username: 'ops',
      hostKeyFingerprint: 'SHA256:xyz',
      updatedAt: 'rev-1'
    },
    target: { host: '10.0.1.5', port: 22, username: 'ops' }
  })
}))

vi.mock('../../connectors/llm-deploy.connector', () => ({
  invokeLlmHostTemplate: (...args: unknown[]) => mock.invoke(...args)
}))

vi.mock('../../services/tunnel.service', () => ({
  openManagedTunnel: (...args: unknown[]) => mock.openTunnel(...args),
  closeManagedTunnel: (...args: unknown[]) => mock.closeTunnel(...args),
  isManagedTunnelActive: () => true
}))

import { clearPendingLlmPlans } from '../../services/llm-deploy.service'

const probeData = {
  host: { os: 'ubuntu', version: '22.04', arch: 'x86_64', kernel: '6.8', cpuCount: 8, memoryAvailableKiB: 16_000_000, homeWritable: true, pythonVersion: '3.10' },
  docker: { cliInstalled: true, daemonVersion: '27.4.0', nvidiaRuntime: true },
  gpu: { count: 1, devices: [{ index: 0, name: 'A10', driverVersion: '550.54', memoryTotalMiB: 24576, memoryFreeMiB: 22000 }] },
  toolkit: { installed: true, cdiConfigured: true },
  disk: { path: '/home/ops/.opswharf-llm', freeKiB: 100 * 1_048_576, writable: true },
  port: { port: 11434, state: 'not_listening' },
  network: { checked: true, endpoint: 'https://registry.ollama.ai', reachable: true },
  offlineDir: { checked: false, path: null, exists: null, valid: null, reason: null }
}

const okDeploy = {
  status: 'succeeded',
  healthStatus: 'passed',
  verified: true,
  verify: {
    containerRunning: true,
    modelsEndpointOk: true,
    expectedModelPresent: true,
    inferenceOk: true,
    latencyMs: 95,
    sampleOutputPreview: 'OK'
  }
}

function getTool(name: string) {
  return createOpsTools({
    scope: () => new Set(['ssh-1']),
    scopeRevision: () => 'rev-1',
    taskSignal: () => mock.signal,
    taskWriteBlock: () => mock.writeBlock,
    moduleAdmin: () => mock.moduleAdmin,
    getPolicy: () => normalizePolicy({ deniedWriteTools: mock.deniedTools }),
    requestApproval: mock.approve,
    audit: mock.audit
  }).find((t) => t.name === name)!
}

describe('117 MCP 工具契约、114 策略联动与 116 终态验收', () => {
  beforeEach(() => {
    mock.userData = mkdtempSync(join(tmpdir(), 'opswharf-llm-mcp-'))
    mock.secrets.clear()
    clearPendingLlmPlans()
    vi.clearAllMocks()
    mock.signal = new AbortController().signal
    mock.writeBlock = null
    mock.deniedTools = []
    mock.moduleAdmin = false
    mock.approve.mockResolvedValue(true)
  })

  afterEach(() => {
    rmSync(mock.userData, { recursive: true, force: true })
  })

  it('只读/草稿模式与任务取消信号拦截全部 5 个写工具，且未授权目标零执行', async () => {
    mock.writeBlock = '当前任务仅授权只读分析'
    const writeNames = [
      'ops_llm_apply',
      'ops_llm_stop',
      'ops_llm_rollback',
      'ops_llm_uninstall',
      'ops_llm_register_provider'
    ]
    for (const name of writeNames) {
      await expect(getTool(name).handler({ connectionId: 'ssh-1' })).rejects.toThrow('只读')
    }
    expect(mock.approve).not.toHaveBeenCalled()
    expect(mock.invoke).not.toHaveBeenCalled()

    mock.writeBlock = null
    const ctrl = new AbortController()
    ctrl.abort()
    mock.signal = ctrl.signal
    await expect(getTool('ops_llm_probe').handler({ connectionId: 'ssh-1', framework: 'ollama' })).rejects.toThrow('取消')
  })

  it('ops_llm_apply 携带 rollbackVersion 时，禁用 ops_llm_rollback 会联动阻断', async () => {
    mock.invoke.mockResolvedValueOnce(probeData)
    const p1 = (await getTool('ops_llm_plan').handler({
      connectionId: 'ssh-1',
      serviceName: 'ollama-1',
      framework: 'ollama',
      model: 'qwen2.5:7b',
      modelSource: 'ollama',
      port: 11434
    })) as LlmDeployPlan
    expect(JSON.parse(mock.audit.mock.calls.at(-1)![0].args)).toEqual({ planId: p1.planId, planHash: p1.planHash })

    mock.invoke.mockResolvedValueOnce(okDeploy)
    await getTool('ops_llm_apply').handler({ connectionId: 'ssh-1', planId: p1.planId, planHash: p1.planHash })

    mock.invoke.mockResolvedValueOnce(probeData)
    const p2 = (await getTool('ops_llm_plan').handler({
      connectionId: 'ssh-1',
      serviceName: 'ollama-1',
      framework: 'ollama',
      model: 'qwen2.5:14b',
      modelSource: 'ollama',
      port: 11434,
      rollbackVersion: 1
    })) as LlmDeployPlan

    mock.deniedTools = ['ops_llm_rollback']
    mock.approve.mockClear()
    await expect(
      getTool('ops_llm_apply').handler({ connectionId: 'ssh-1', planId: p2.planId, planHash: p2.planHash })
    ).rejects.toThrow('禁用')
    expect(mock.approve).not.toHaveBeenCalled()
  })

  it('ops_llm_verify 失败触发 context.ts failedProbe 审计错误与 acp-outcome 阻断', async () => {
    mock.invoke.mockResolvedValueOnce(probeData)
    const p1 = (await getTool('ops_llm_plan').handler({
      connectionId: 'ssh-1',
      serviceName: 'ollama-2',
      framework: 'ollama',
      model: 'qwen2.5:7b',
      modelSource: 'ollama',
      port: 11434
    })) as LlmDeployPlan
    mock.invoke.mockResolvedValueOnce(okDeploy)
    const deployed = (await getTool('ops_llm_apply').handler({
      connectionId: 'ssh-1',
      planId: p1.planId,
      planHash: p1.planHash
    })) as { deployId: string }

    mock.invoke.mockResolvedValueOnce({
      ok: false,
      containerRunning: true,
      modelsEndpointOk: false,
      expectedModelPresent: false,
      inferenceOk: false
    })
    const res = await getTool('ops_llm_verify').handler({ connectionId: 'ssh-1', deployId: deployed.deployId })
    expect(mock.audit.mock.calls.at(-1)![0]).toMatchObject({ tool: 'ops_llm_verify', status: 'error' })
    expect(acpToolFailure('ops_llm_verify', res)).toBeTruthy()
  })

  it('真实调用 ops_llm_rollback 成功回执不附带 recovery 且通过 acpToolFailure，异常回执全部拦截', async () => {
    // 1. v1 成功
    mock.invoke.mockResolvedValueOnce(probeData)
    const p1 = (await getTool('ops_llm_plan').handler({
      connectionId: 'ssh-1',
      serviceName: 'ollama-rb',
      framework: 'ollama',
      model: 'qwen2.5:7b',
      modelSource: 'ollama',
      port: 11434
    })) as LlmDeployPlan
    mock.invoke.mockResolvedValueOnce(okDeploy)
    await getTool('ops_llm_apply').handler({ connectionId: 'ssh-1', planId: p1.planId, planHash: p1.planHash })

    // 2. v2 失败
    mock.invoke.mockResolvedValueOnce(probeData)
    const p2 = (await getTool('ops_llm_plan').handler({
      connectionId: 'ssh-1',
      serviceName: 'ollama-rb',
      framework: 'ollama',
      model: 'qwen2.5:14b',
      modelSource: 'ollama',
      port: 11434
    })) as LlmDeployPlan
    mock.invoke.mockResolvedValueOnce({ status: 'failed', healthStatus: 'failed', healthFailureConfirmed: true })
    const v2 = (await getTool('ops_llm_apply').handler({
      connectionId: 'ssh-1',
      planId: p2.planId,
      planHash: p2.planHash
    })) as LlmDeployReceipt

    // 3. 真实调用 ops_llm_rollback 恢复至 v1 -> 返回回执不带 recovery 且通过 acpToolFailure 与审计 ok
    mock.invoke.mockResolvedValueOnce(okDeploy)
    const rbReceipt = (await getTool('ops_llm_rollback').handler({
      connectionId: 'ssh-1',
      deployId: v2.deployId,
      rollbackVersion: 1
    })) as LlmDeployReceipt
    expect(rbReceipt.status).toBe('succeeded')
    expect(rbReceipt.healthStatus).toBe('passed')
    expect(rbReceipt.recovery).toBeUndefined()
    expect(acpToolFailure('ops_llm_rollback', rbReceipt)).toBeUndefined()
    expect(mock.audit.mock.calls.at(-1)![0]).toMatchObject({ tool: 'ops_llm_rollback', status: 'ok', approval: 'allowed' })

    // 其余写工具成功与异常终态核验
    expect(acpToolFailure('ops_llm_apply', { status: 'succeeded', healthStatus: 'passed', verified: true })).toBeUndefined()
    expect(acpToolFailure('ops_llm_stop', { status: 'succeeded', deployStatus: 'stopped', verified: true })).toBeUndefined()
    expect(acpToolFailure('ops_llm_uninstall', { status: 'succeeded', deployStatus: 'uninstalled', verified: true })).toBeUndefined()
    expect(acpToolFailure('ops_llm_register_provider', { status: 'succeeded', deployStatus: 'succeeded', verified: true })).toBeUndefined()

    expect(acpToolFailure('ops_llm_apply', { status: 'succeeded', healthStatus: 'failed' })).toBeTruthy()
    expect(acpToolFailure('ops_llm_apply', { status: 'failed', healthStatus: 'failed', recovery: { status: 'rolled_back' } })).toBeTruthy()
    expect(acpToolFailure('ops_llm_rollback', { status: 'manual_takeover', healthStatus: 'skipped' })).toBeTruthy()
    expect(acpToolFailure('ops_llm_stop', { status: 'manual_takeover', verified: false })).toBeTruthy()
    expect(acpToolFailure('ops_llm_stop', { status: 'succeeded' })).toBeTruthy()
    expect(acpToolFailure('ops_llm_uninstall', { status: 'manual_takeover', verified: false })).toBeTruthy()
    expect(acpToolFailure('ops_llm_uninstall', { status: 'succeeded' })).toBeTruthy()
    expect(acpToolFailure('ops_llm_register_provider', { status: 'failed', verified: false })).toBeTruthy()
    expect(acpToolFailure('ops_llm_register_provider', { status: 'succeeded' })).toBeTruthy()
  })
})
