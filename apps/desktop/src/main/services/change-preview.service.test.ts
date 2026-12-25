import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredConnection } from '../models/connection.repository'
import { findDeniedWriteTools, normalizePolicy, resolveEffectiveDeniedTools } from '../ai/governance.model'
import { claimDeployment, getDeploymentLockStatus } from './deployment-lock'

const mocks = vi.hoisted(() => ({
  connections: [] as StoredConnection[],
  scheduledTasks: [] as Array<{
    id: string
    name: string
    templateId: string
    connectionIds: string[]
    cron: string
    enabled: boolean
  }>,
  llmRecords: new Map<string, Record<string, unknown>>(),
  maintainHost: vi.fn(),
  prepareServiceAction: vi.fn(),
  releaseServiceActionPreview: vi.fn(),
  prepareDockerAction: vi.fn(),
  peekDockerActionState: vi.fn(),
  releaseDockerActionPreview: vi.fn(),
  prepareScriptRun: vi.fn(),
  releaseScriptPreview: vi.fn(),
  prepareStorageCleanup: vi.fn(),
  releaseStorageCleanupPreview: vi.fn(),
  inspectMysqlWrite: vi.fn(),
  inspectRedisWrite: vi.fn(),
  runRedisCommand: vi.fn(),
  graphRequest: vi.fn(),
  aiSettings: { version: 1, providers: [] as Array<{ providerId: string }>, active: null }
}))

vi.mock('electron', () => ({ app: { getPath: () => process.env.TEMP ?? '.' } }))
vi.mock('../models/connection.repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../models/connection.repository')>()),
  readConnections: vi.fn(async () => mocks.connections)
}))
vi.mock('../models/scheduled-task.repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../models/scheduled-task.repository')>()),
  readScheduledTasks: vi.fn(async () => mocks.scheduledTasks)
}))
vi.mock('../models/llm-deploy.repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../models/llm-deploy.repository')>()),
  getLlmDeployRecord: vi.fn(async (id: string) => mocks.llmRecords.get(id) ?? null)
}))
vi.mock('../models/ai-model-settings.store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../models/ai-model-settings.store')>()),
  readAiModelSettings: vi.fn(async () => mocks.aiSettings)
}))
vi.mock('./ssh-maintenance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ssh-maintenance')>()),
  maintainHost: (...args: unknown[]) => mocks.maintainHost(...args)
}))
vi.mock('./service.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./service.service')>()),
  prepareServiceAction: (...args: unknown[]) => mocks.prepareServiceAction(...args),
  releaseServiceActionPreview: (...args: unknown[]) => mocks.releaseServiceActionPreview(...args)
}))
vi.mock('./docker.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./docker.service')>()),
  prepareDockerAction: (...args: unknown[]) => mocks.prepareDockerAction(...args),
  peekDockerActionState: (...args: unknown[]) => mocks.peekDockerActionState(...args),
  releaseDockerActionPreview: (...args: unknown[]) => mocks.releaseDockerActionPreview(...args)
}))
vi.mock('./script.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./script.service')>()),
  prepareScriptRun: (...args: unknown[]) => mocks.prepareScriptRun(...args),
  releaseScriptPreview: (...args: unknown[]) => mocks.releaseScriptPreview(...args)
}))
vi.mock('./storage-governance.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./storage-governance.service')>()),
  prepareStorageCleanup: (...args: unknown[]) => mocks.prepareStorageCleanup(...args),
  releaseStorageCleanupPreview: (...args: unknown[]) => mocks.releaseStorageCleanupPreview(...args)
}))
vi.mock('./query.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./query.service')>()),
  inspectMysqlWrite: (...args: unknown[]) => mocks.inspectMysqlWrite(...args),
  inspectPostgresWrite: (...args: unknown[]) => mocks.inspectMysqlWrite(...args)
}))
vi.mock('./redis.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./redis.service')>()),
  inspectRedisWrite: (...args: unknown[]) => mocks.inspectRedisWrite(...args),
  command: (...args: unknown[]) => mocks.runRedisCommand(...args)
}))
vi.mock('./k8s-graph-agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./k8s-graph-agent')>()),
  graphRequest: (...args: unknown[]) => mocks.graphRequest(...args)
}))

import {
  buildToolPreviewSummary,
  cachedChangePreviewCount,
  clearChangePreviewCache,
  extractPreviewConnectionIds,
  previewChange,
  resolveOrPreviewForWrite,
  setChangePreviewHardBlockHook,
  verifyBeforeCommit,
  type ChangePreviewContext
} from './change-preview.service'
import { buildConflict, PreApprovalBlockedError } from './change-preview.model'

function makeConn(overrides: Partial<StoredConnection> = {}): StoredConnection {
  return {
    id: 'ssh-1',
    name: 'prod-web',
    type: 'ssh',
    host: '10.0.0.10',
    port: 22,
    username: 'ops',
    database: '',
    env: 'prod',
    readonly: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function makeCtx(overrides: Partial<ChangePreviewContext> = {}): ChangePreviewContext {
  const revs: Record<string, string> = {
    'ssh-1': '2026-01-01T00:00:00.000Z',
    'mysql-1': '2026-01-01T00:00:00.000Z',
    'redis-1': '2026-01-01T00:00:00.000Z'
  }
  return {
    taskId: 'task-135',
    signal: new AbortController().signal,
    scope: new Set(['ssh-1', 'mysql-1', 'redis-1']),
    scopeRevision: (id) => revs[id],
    moduleAdmin: false,
    policy: normalizePolicy({}),
    ...overrides
  }
}

describe('114 全量联动禁用纯函数 resolveEffectiveDeniedTools（M135-6）', () => {
  it('覆盖文件、Compose、负载均衡、项目发布、大模型与模块映射全部联动规则', () => {
    expect(resolveEffectiveDeniedTools('ops_file_apply')).toEqual(expect.arrayContaining(['ops_file_apply', 'ops_sftp_write']))
    expect(resolveEffectiveDeniedTools('ops_file_restore')).toEqual(expect.arrayContaining(['ops_file_restore', 'ops_sftp_write']))
    expect(resolveEffectiveDeniedTools('ops_sftp_write')).toEqual(expect.arrayContaining(['ops_sftp_write', 'ops_file_apply']))
    expect(resolveEffectiveDeniedTools('ops_docker_deploy', { rollbackVersion: 1 })).toEqual(
      expect.arrayContaining(['ops_docker_deploy', 'ops_deploy_execute', 'ops_deploy_rollback'])
    )
    expect(resolveEffectiveDeniedTools('ops_deploy_execute', {}, { includesRecovery: true })).toEqual(
      expect.arrayContaining(['ops_deploy_execute', 'ops_docker_deploy', 'ops_deploy_rollback'])
    )
    expect(resolveEffectiveDeniedTools('ops_lb_apply')).toEqual(expect.arrayContaining(['ops_lb_apply', 'ops_lb_rollback']))
    expect(resolveEffectiveDeniedTools('ops_lb_adjust')).toEqual(expect.arrayContaining(['ops_lb_adjust', 'ops_lb_rollback']))
    expect(resolveEffectiveDeniedTools('ops_project_release_execute', {}, { includesRecovery: true })).toEqual(
      expect.arrayContaining(['ops_project_release_execute', 'ops_project_release_rollback'])
    )
    expect(resolveEffectiveDeniedTools('ops_llm_apply', { rollbackVersion: 2 })).toEqual(
      expect.arrayContaining(['ops_llm_apply', 'ops_llm_rollback'])
    )
    expect(resolveEffectiveDeniedTools('ops_module_apply', {}, { moduleAction: 'scheduled.save' })).toEqual(
      expect.arrayContaining(['ops_module_apply', 'ops_create_inspection_plan'])
    )
    expect(resolveEffectiveDeniedTools('ops_module_apply', {}, { moduleAction: 'infra.scale' })).toEqual(
      expect.arrayContaining(['ops_module_apply', 'ops_k8s_scale_deployment'])
    )

    const policy = normalizePolicy({ deniedWriteTools: ['ops_sftp_write'] })
    expect(findDeniedWriteTools(policy, 'ops_file_apply')).toEqual(['ops_sftp_write'])
  })
})

describe('change-preview.service 核心预演、幂等、冲突、防池耗尽与 TOCTOU', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearChangePreviewCache()
    setChangePreviewHardBlockHook(null)
    mocks.connections = [
      makeConn({ id: 'ssh-1', name: 'prod-web', type: 'ssh' }),
      makeConn({ id: 'mysql-1', name: 'orders-db', type: 'mysql', port: 3306, database: 'orders' }),
      makeConn({ id: 'redis-1', name: 'cache-1', type: 'redis', port: 6379 })
    ]
    mocks.scheduledTasks = []
    mocks.llmRecords.clear()
    mocks.aiSettings = { version: 1, providers: [], active: null }
  })

  afterEach(() => {
    setChangePreviewHardBlockHook(null)
  })

  it('M135-4：连续调用 40 次只读预演不耗尽写预览池且不消费、不续期既有 planId', async () => {
    const fixedExpiry = Date.now() + 120_000
    const planHash = 'a'.repeat(64)
    const activePlans = new Map([
      [
        'plan-keep',
        {
          planId: 'plan-keep',
          planHash,
          connectionId: 'ssh-1',
          env: 'prod' as const,
          connectionName: 'prod-web',
          revision: '2026-01-01T00:00:00.000Z',
          expiresAt: fixedExpiry,
          target: '/home/ops/app.conf',
          before: '1'.repeat(64),
          after: '2'.repeat(64),
          diff: '-a\n+b',
          backup: true,
          impact: '覆盖前备份'
        }
      ]
    ])
    const liveTempPreviews = new Set<string>()
    let seq = 0
    mocks.prepareServiceAction.mockImplementation(async () => {
      const id = `svc-prev-${++seq}`
      liveTempPreviews.add(id)
      return {
        previewId: id,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        connectionId: 'ssh-1',
        connectionName: 'prod-web',
        env: 'prod',
        unit: 'nginx.service',
        action: 'restart',
        currentState: 'active'
      }
    })
    mocks.releaseServiceActionPreview.mockImplementation((id: string) => {
      liveTempPreviews.delete(id)
    })

    const ctx = makeCtx({
      peekers: {
        peekMaintenancePlan: (id, hash) => {
          const item = activePlans.get(id)
          return item && item.planHash === hash ? { ...item } : null
        }
      }
    })

    for (let i = 0; i < 40; i++) {
      const res1 = await previewChange('ops_service_action', { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' }, ctx)
      expect(res1.preview.status).toBe('ready')
      const res2 = await previewChange('ops_file_apply', { connectionId: 'ssh-1', planId: 'plan-keep', planHash }, ctx)
      expect(res2.preview.status).toBe('ready')
      expect(res2.preview.planHash).toBe(planHash) // Q2：两阶段 planHash === domainPlanHash
      expect(res2.preview.previewHash).toMatch(/^[a-f0-9]{64}$/)
      expect(res2.preview.previewHash).not.toBe(planHash)
    }

    expect(liveTempPreviews.size).toBe(0)
    expect(activePlans.has('plan-keep')).toBe(true)
    expect(activePlans.get('plan-keep')!.expiresAt).toBe(fixedExpiry)
  })

  it('Q4：被 114 禁用（含联动禁用）的写工具允许只读预演但强制返回 conflict + policy_denied (blocking)', async () => {
    mocks.prepareServiceAction.mockResolvedValue({
      previewId: 'svc-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: 'ssh-1',
      connectionName: 'prod-web',
      env: 'prod',
      unit: 'nginx.service',
      action: 'restart',
      currentState: 'active'
    })
    const policy = normalizePolicy({ deniedWriteTools: ['ops_service_action'] })
    const { preview } = await previewChange(
      'ops_service_action',
      { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' },
      makeCtx({ policy })
    )
    expect(preview.status).toBe('conflict')
    expect(preview.conflicts.some((c) => c.code === 'policy_denied' && c.severity === 'blocking')).toBe(true)
    expect(preview.conflicts[0].message).toContain('禁止提交执行')

    await expect(
      resolveOrPreviewForWrite('ops_service_action', { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' }, makeCtx({ policy }))
    ).rejects.toMatchObject({ preApprovalBlocked: 'policy_denied' })
  })

  it('精确 noop 短路覆盖服务、容器、巡检计划、Redis DEL，且数据库 SQL 保守不判 noop（Q5/Q6）', async () => {
    // 1. ops_docker_action start on running -> exact noop
    mocks.prepareDockerAction.mockResolvedValue({
      previewId: 'dk-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: 'ssh-1',
      connectionName: 'prod-web',
      env: 'prod',
      containerId: 'abcdef1234567890',
      containerName: 'api',
      action: 'start'
    })
    mocks.peekDockerActionState.mockReturnValue('running')
    const dk = await resolveOrPreviewForWrite('ops_docker_action', { connectionId: 'ssh-1', containerId: 'abcdef123456', action: 'start' }, makeCtx())
    expect(dk.kind).toBe('noop')
    expect(mocks.releaseDockerActionPreview).toHaveBeenCalledWith('dk-1')

    // 2. ops_create_inspection_plan：同名同配置已启用 -> noop；同名不同配置 -> name_conflict
    mocks.scheduledTasks = [
      { id: 'st-1', name: '每日巡检', templateId: 'ssh-host-metrics', connectionIds: ['ssh-1'], cron: '0 2 * * *', enabled: true }
    ]
    const planSame = await resolveOrPreviewForWrite(
      'ops_create_inspection_plan',
      { name: '每日巡检', templateId: 'ssh-host-metrics', connectionIds: ['ssh-1'], frequency: 'daily', time: '02:00', delivery: 'workspace' },
      makeCtx()
    )
    expect(planSame.kind).toBe('noop')

    await expect(
      resolveOrPreviewForWrite(
        'ops_create_inspection_plan',
        { name: '每日巡检', templateId: 'ssh-host-metrics', connectionIds: ['ssh-1'], frequency: 'daily', time: '03:00', delivery: 'workspace' },
        makeCtx()
      )
    ).rejects.toMatchObject({ preApprovalBlocked: 'conflict' })

    // 3. Q6：MySQL 保守 estimated -> ready，不判 noop
    mocks.inspectMysqlWrite.mockResolvedValue({ kind: 'update', statement: 'UPDATE t SET a=1 WHERE id=999', estimatedRows: 0 })
    const sqlRes = await resolveOrPreviewForWrite('ops_mysql_write', { connectionId: 'mysql-1', sql: 'UPDATE t SET a=1 WHERE id=999' }, makeCtx())
    expect(sqlRes.kind).toBe('ready')

    // 4. Q6：Redis 仅 DEL 键均不存在判 exact noop；SET 始终 ready
    mocks.inspectRedisWrite.mockResolvedValueOnce({ command: 'DEL k1 k2', keys: ['k1', 'k2'] })
    mocks.runRedisCommand.mockResolvedValueOnce({ rows: ['0'], durationMs: 2 })
    const delRes = await resolveOrPreviewForWrite('ops_redis_write', { connectionId: 'redis-1', db: 0, command: 'DEL k1 k2' }, makeCtx())
    expect(delRes.kind).toBe('noop')

    mocks.inspectRedisWrite.mockResolvedValueOnce({ command: 'SET k1 v1', keys: ['k1'] })
    const setRes = await resolveOrPreviewForWrite('ops_redis_write', { connectionId: 'redis-1', db: 0, command: 'SET k1 v1' }, makeCtx())
    expect(setRes.kind).toBe('ready')
  })

  it('建议项：ops_storage_cleanup 先校验路径归属/非受保护/非软链再判 noop', async () => {
    // 越界路径 -> file_conflict（绝不判 noop）
    const outside = await previewChange(
      'ops_storage_cleanup',
      { connectionId: 'ssh-1', roots: ['/var/log/app'], paths: ['/etc/passwd'] },
      makeCtx()
    )
    expect(outside.preview.status).toBe('conflict')
    expect(outside.preview.conflicts[0].code).toBe('file_conflict')
    expect(mocks.prepareStorageCleanup).not.toHaveBeenCalled()

    // 合法归属路径但全部已不存在 -> exact noop
    mocks.prepareStorageCleanup.mockResolvedValueOnce({
      cleanupId: 'cl-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: 'ssh-1',
      connectionName: 'prod-web',
      env: 'prod',
      script: '',
      targets: [],
      rejected: [{ path: '/var/log/app/old.log', reason: '文件不存在' }],
      totalBytes: 0,
      activeMinutes: 60
    })
    const absent = await previewChange(
      'ops_storage_cleanup',
      { connectionId: 'ssh-1', roots: ['/var/log/app'], paths: ['/var/log/app/old.log'] },
      makeCtx()
    )
    expect(absent.preview.status).toBe('noop')
    expect(mocks.releaseStorageCleanupPreview).toHaveBeenCalledWith('cl-1')
  })

  it('检测 lock_busy（纯只读锁查询）、revision_mismatch、多连接越界与 Step 2 硬拒绝槽位', async () => {
    const lock = claimDeployment('ssh-1')
    try {
      expect(getDeploymentLockStatus('ssh-1').locked).toBe(true)
      mocks.prepareServiceAction.mockResolvedValue({
        previewId: 'svc-lock',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        connectionId: 'ssh-1',
        connectionName: 'prod-web',
        env: 'prod',
        unit: 'nginx.service',
        action: 'restart',
        currentState: 'active'
      })
      const locked = await previewChange('ops_service_action', { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' }, makeCtx())
      expect(locked.preview.status).toBe('conflict')
      expect(locked.preview.conflicts.some((c) => c.code === 'lock_busy')).toBe(true)
    } finally {
      lock.release()
    }

    // revision_mismatch
    const mismatched = await previewChange(
      'ops_service_action',
      { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' },
      makeCtx({ scopeRevision: () => '2026-99-99T00:00:00.000Z' })
    )
    expect(mismatched.preview.status).toBe('conflict')
    expect(mismatched.preview.conflicts.some((c) => c.code === 'revision_mismatch')).toBe(true)

    // 多连接提取与越界拦截（M135-3）
    const ids = await extractPreviewConnectionIds('ops_create_inspection_plan', { connectionIds: ['ssh-1', 'ssh-out'] })
    expect(ids).toEqual(['ssh-1', 'ssh-out'])
    await expect(
      previewChange(
        'ops_create_inspection_plan',
        { name: 'test', templateId: 'ssh-host-metrics', connectionIds: ['ssh-1', 'ssh-out'], frequency: 'daily', time: '02:00', delivery: 'workspace' },
        makeCtx()
      )
    ).rejects.toThrow(/范围/)

    // Step 2：144 前置硬拒绝槽位
    setChangePreviewHardBlockHook(() => buildConflict('precondition_failed', '命中灾难性硬红线', '禁止执行'))
    await expect(
      resolveOrPreviewForWrite('ops_service_action', { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' }, makeCtx())
    ).rejects.toBeInstanceOf(PreApprovalBlockedError)
  })

  it('Step 6 verifyBeforeCommit 防 TOCTOU：拦截修订漂移、基线漂移与策略加严', async () => {
    mocks.prepareServiceAction.mockResolvedValue({
      previewId: 'svc-toctou',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: 'ssh-1',
      connectionName: 'prod-web',
      env: 'prod',
      unit: 'nginx.service',
      action: 'restart',
      currentState: 'active'
    })
    const ctx = makeCtx()
    const ready = await resolveOrPreviewForWrite(
      'ops_service_action',
      { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' },
      ctx
    )
    expect(ready.kind).toBe('ready')
    if (ready.kind !== 'ready') return
    expect(ready.stored.preview.target.targetRevision).toMatch(/^[a-f0-9]{12}$/)

    // 基线漂移阻断
    await expect(
      verifyBeforeCommit(ready.stored, ctx, { recheckBaseline: async () => 'drifted-digest' })
    ).rejects.toThrow(/resource_drift/)

    // 连接完整指纹漂移阻断（即使 updatedAt 相同，host 变更也会导致 fullTargetRevision 变化）
    mocks.connections = [makeConn({ id: 'ssh-1', host: '10.0.0.99' })]
    await expect(verifyBeforeCommit(ready.stored, ctx)).rejects.toThrow(/revision_mismatch/)

    // 策略加严阻断
    mocks.connections = [makeConn({ id: 'ssh-1' })]
    await expect(
      verifyBeforeCommit(ready.stored, { ...ctx, policy: normalizePolicy({ deniedWriteTools: ['ops_service_action'] }) })
    ).rejects.toThrow(/禁用/)
  })

  it('P2：ops_k8s_scale_deployment 与 ops_k8s_update_image 通过只读 graphRequest(workloads) 探查 uid/replicas/image', async () => {
    mocks.graphRequest.mockResolvedValue({
      rows: [
        {
          name: 'web-api',
          uid: 'uid-123',
          replicas: 2,
          containers: [{ name: 'api', image: 'registry.local/api:1.0.0' }]
        }
      ]
    })

    // 1. 副本数已一致 -> exact noop
    const scaleNoop = await previewChange(
      'ops_k8s_scale_deployment',
      { connectionId: 'ssh-1', clusterId: 'cls-1', name: 'web-api', uid: 'uid-123', replicas: 2 },
      makeCtx()
    )
    expect(scaleNoop.preview.status).toBe('noop')
    expect(scaleNoop.preview.idempotency.confidence).toBe('exact')

    // 2. UID 漂移 -> resource_drift (conflict)
    const scaleDrift = await previewChange(
      'ops_k8s_scale_deployment',
      { connectionId: 'ssh-1', clusterId: 'cls-1', name: 'web-api', uid: 'uid-old', replicas: 4 },
      makeCtx()
    )
    expect(scaleDrift.preview.status).toBe('conflict')
    expect(scaleDrift.preview.conflicts.some((c) => c.code === 'resource_drift')).toBe(true)

    // 3. 副本变更 -> ready
    const scaleReady = await previewChange(
      'ops_k8s_scale_deployment',
      { connectionId: 'ssh-1', clusterId: 'cls-1', name: 'web-api', uid: 'uid-123', replicas: 5 },
      makeCtx()
    )
    expect(scaleReady.preview.status).toBe('ready')
    expect(scaleReady.preview.changes.join(' ')).toContain('2 → 5')

    // 4. 容器不存在 -> precondition_failed
    const badContainer = await previewChange(
      'ops_k8s_update_image',
      { connectionId: 'ssh-1', clusterId: 'cls-1', name: 'web-api', uid: 'uid-123', container: 'missing', image: 'registry.local/api:2.0.0' },
      makeCtx()
    )
    expect(badContainer.preview.status).toBe('conflict')
    expect(badContainer.preview.conflicts.some((c) => c.code === 'precondition_failed')).toBe(true)

    // 5. 镜像已一致 -> exact noop；镜像更新 -> ready 且带 packageChanges
    const imgNoop = await previewChange(
      'ops_k8s_update_image',
      { connectionId: 'ssh-1', clusterId: 'cls-1', name: 'web-api', uid: 'uid-123', container: 'api', image: 'registry.local/api:1.0.0' },
      makeCtx()
    )
    expect(imgNoop.preview.status).toBe('noop')

    const imgReady = await previewChange(
      'ops_k8s_update_image',
      { connectionId: 'ssh-1', clusterId: 'cls-1', name: 'web-api', uid: 'uid-123', container: 'api', image: 'registry.local/api:2.0.0' },
      makeCtx()
    )
    expect(imgReady.preview.status).toBe('ready')
    expect(imgReady.preview.packageChanges[0]).toMatchObject({
      name: 'api',
      currentVersion: 'registry.local/api:1.0.0',
      targetVersion: 'registry.local/api:2.0.0'
    })

    // 6. 建议 #2：K8s 工具在目标主机变更锁被占用时跳过远端 graphRequest
    mocks.graphRequest.mockClear()
    const k8sLock = claimDeployment('ssh-1')
    try {
      const k8sLocked = await previewChange(
        'ops_k8s_scale_deployment',
        { connectionId: 'ssh-1', clusterId: 'cls-1', name: 'web-api', uid: 'uid-123', replicas: 5 },
        makeCtx()
      )
      expect(k8sLocked.preview.status).toBe('conflict')
      expect(k8sLocked.preview.conflicts.some((c) => c.code === 'lock_busy')).toBe(true)
      expect(mocks.graphRequest).not.toHaveBeenCalled()
    } finally {
      k8sLock.release()
    }
  })

  it('P3：buildToolPreviewSummary 拦截任何 blocking 冲突', () => {
    expect(() =>
      buildToolPreviewSummary({
        tool: 'ops_service_action',
        planHash: 'a'.repeat(64),
        resourceType: 'host_service',
        intentSummary: '重启服务',
        changes: ['restart'],
        conflicts: [buildConflict('lock_busy', '锁占用', '等待释放')],
        rollbackSummary: '可重启恢复'
      })
    ).toThrow(PreApprovalBlockedError)
  })

  it('P4：参数白名单、空 scopeRevision、ops_sftp_write 本地前置拦截与 ops_ssh_run_script scriptId 校验及 finally 释放', async () => {
    // 1. 白名单拦截未声明字段与 revision/凭据键
    const toolSchemas = new Map<string, Record<string, unknown>>([
      ['ops_service_action', { type: 'object', properties: { connectionId: { type: 'string' }, unit: { type: 'string' }, action: { type: 'string' } } }]
    ])
    await expect(
      previewChange('ops_service_action', { connectionId: 'ssh-1', unit: 'nginx', action: 'restart', rogueField: 1 }, makeCtx({ toolSchemas }))
    ).rejects.toThrow(/未声明/)
    await expect(
      previewChange('ops_service_action', { connectionId: 'ssh-1', unit: 'nginx', action: 'restart', password: 'secret' }, makeCtx({ toolSchemas }))
    ).rejects.toThrow(/禁止/)

    // 2. ctx.scope !== null 且 scopeRevision(id) 为空 -> revision_mismatch
    const emptyRev = await previewChange(
      'ops_service_action',
      { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' },
      makeCtx({ scopeRevision: () => undefined })
    )
    expect(emptyRev.preview.status).toBe('conflict')
    expect(emptyRev.preview.conflicts.some((c) => c.code === 'revision_mismatch')).toBe(true)

    // 3. 必改项 2：ops_sftp_write 使用真实 remotePath 字段并透传 toolSchemas；扩展名非法 / 超 64 KiB / 含敏感凭据均本地拦截，绝不发远端 maintainHost
    const sftpSchemas = new Map<string, Record<string, unknown>>([
      [
        'ops_sftp_write',
        {
          type: 'object',
          properties: {
            connectionId: { type: 'string' },
            remotePath: { type: 'string' },
            content: { type: 'string' }
          }
        }
      ]
    ])
    const badExt = await previewChange(
      'ops_sftp_write',
      { connectionId: 'ssh-1', remotePath: '/home/ops/evil.sh', content: 'echo hi' },
      makeCtx({ toolSchemas: sftpSchemas })
    )
    expect(badExt.preview.status).toBe('conflict')
    expect(badExt.preview.conflicts[0].code).toBe('file_conflict')
    expect(mocks.maintainHost).not.toHaveBeenCalled()

    const tooLarge = await previewChange(
      'ops_sftp_write',
      { connectionId: 'ssh-1', remotePath: '/home/ops/app.conf', content: 'x'.repeat(65 * 1024) },
      makeCtx({ toolSchemas: sftpSchemas })
    )
    expect(tooLarge.preview.status).toBe('conflict')
    expect(tooLarge.preview.conflicts[0].code).toBe('file_conflict')
    expect(mocks.maintainHost).not.toHaveBeenCalled()

    const sensitive = await previewChange(
      'ops_sftp_write',
      { connectionId: 'ssh-1', remotePath: '/home/ops/app.conf', content: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----' },
      makeCtx({ toolSchemas: sftpSchemas })
    )
    expect(sensitive.preview.status).toBe('conflict')
    expect(sensitive.preview.conflicts[0].message).toContain('敏感凭据')
    expect(mocks.maintainHost).not.toHaveBeenCalled()

    // 4. ops_ssh_run_script 经 scriptId 路径同样触发 assertAgentScript 并在 finally 中释放预览票据
    mocks.prepareScriptRun.mockResolvedValueOnce({
      previewId: 'script-prev-danger',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: 'ssh-1',
      connectionName: 'prod-web',
      env: 'prod',
      scriptName: 'danger.sh',
      interpreter: 'bash',
      workdir: '/tmp',
      content: 'rm -rf /',
      contentHash: 'f'.repeat(64),
      args: [],
      timeoutMs: 30_000
    })
    const badScript = await previewChange(
      'ops_ssh_run_script',
      { connectionId: 'ssh-1', scriptId: 'saved-danger-script' },
      makeCtx()
    )
    expect(badScript.preview.status).toBe('conflict')
    expect(mocks.releaseScriptPreview).toHaveBeenCalledWith('script-prev-danger')
  })

  it('建议 #1 & #2：异常路径 finally 释放预览池且 StoredChangePreview 定时器随清理与消费同步 clearTimeout', async () => {
    // 建议 #1：适配器中间抛错仍释放 docker 预览票据
    mocks.prepareDockerAction.mockResolvedValueOnce({
      previewId: 'dk-err-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: 'ssh-1',
      connectionName: 'prod-web',
      env: 'prod',
      containerId: 'abcdef123456',
      containerName: 'api',
      action: 'restart'
    })
    mocks.peekDockerActionState.mockImplementationOnce(() => {
      throw new Error('模拟探查中途异常')
    })
    const errRes = await previewChange(
      'ops_docker_action',
      { connectionId: 'ssh-1', containerId: 'abcdef123456', action: 'restart' },
      makeCtx()
    )
    expect(errRes.preview.status).toBe('conflict')
    expect(mocks.releaseDockerActionPreview).toHaveBeenCalledWith('dk-err-1')

    // 建议 #2：verifyBeforeCommit 消费与 clearChangePreviewCache 均调用 clearTimeout 且清空缓存
    clearChangePreviewCache()
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    try {
      mocks.prepareServiceAction.mockResolvedValue({
        previewId: 'svc-timer',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        connectionId: 'ssh-1',
        connectionName: 'prod-web',
        env: 'prod',
        unit: 'nginx.service',
        action: 'restart',
        currentState: 'active'
      })
      const ctx = makeCtx()
      const p1 = await previewChange('ops_service_action', { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' }, ctx)
      expect(cachedChangePreviewCount()).toBe(1)
      await verifyBeforeCommit(p1.stored, ctx)
      expect(cachedChangePreviewCount()).toBe(0)
      expect(clearSpy).toHaveBeenCalled()

      clearSpy.mockClear()
      await previewChange('ops_service_action', { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' }, ctx)
      expect(cachedChangePreviewCount()).toBe(1)
      clearChangePreviewCache()
      expect(cachedChangePreviewCount()).toBe(0)
      expect(clearSpy).toHaveBeenCalled()
    } finally {
      clearSpy.mockRestore()
    }
  })
})
