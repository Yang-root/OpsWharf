import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScriptDefinition, ScriptInput } from '../../shared/api'
import type { StoredConnection } from '../models/connection.repository'
import type { SshTarget } from '../connectors/ssh.connector'

const state = vi.hoisted(() => ({
  connection: null as unknown as StoredConnection,
  saved: null as ScriptDefinition | null,
  startResult: {
    stdout: '',
    stderr: '',
    truncated: false,
    timedOut: false,
    cancelled: false,
    exitCode: 0 as number | null,
    signal: null as string | null
  },
  captured: {
    runs: [] as Array<{ id: string; stdout: string; status: string; cleanupWarning: string | null }>,
    audits: [] as Array<{
      tool: string
      status: string
      approval: string
      connectionId: string
      args: string
    }>
  }
}))

const archive = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../models/ssh-command-audit', () => ({ archiveAgentCommand: archive }))

vi.mock('../models/script-run.repository', () => ({
  appendScriptRun: vi.fn(async (detail: (typeof state.captured.runs)[number]) => {
    state.captured.runs.push(detail)
  }),
  readScriptRuns: vi.fn(async () => []),
  readScriptRun: vi.fn(async () => null)
}))

vi.mock('../ai/audit', () => ({
  appendAiAudit: vi.fn(async (entry: (typeof state.captured.audits)[number]) => {
    state.captured.audits.push(entry)
  })
}))

vi.mock('../models/connection.repository', () => ({
  readConnections: vi.fn(async () => [state.connection])
}))

vi.mock('./ssh.service', () => ({
  resolveSshTarget: vi.fn(async () => {
    if (state.connection.type !== 'ssh') throw new Error('该连接不是 SSH 类型')
    const target: SshTarget = {
      host: state.connection.host,
      port: state.connection.port,
      username: state.connection.username,
      password: 'secret',
      privateKey: '',
      passphrase: ''
    }
    return { connection: state.connection, target }
  })
}))

vi.mock('../models/script.repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/script.repository')>()
  return {
    ...actual,
    readScripts: vi.fn(async () => []),
    readScript: vi.fn(async (id: string) => (state.saved && state.saved.id === id ? { ...state.saved } : null)),
    saveScript: vi.fn(),
    removeScript: vi.fn()
  }
})

vi.mock('../connectors/ssh.connector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../connectors/ssh.connector')>()
  return {
    ...actual,
    prepareSshScript: vi.fn(async () => ({
      client: { end: vi.fn() },
      runDir: '/home/ops/.opswharf/runs/run',
      scriptPath: '/home/ops/.opswharf/runs/run/script.sh',
      cwd: '/home/ops',
      cleanup: async () => null
    })),
    startSshScript: vi.fn(() => ({
      done: Promise.resolve({ ...state.startResult }),
      cancel: vi.fn()
    }))
  }
})

import { scriptContentHash } from '../models/script.repository'
import { prepareSshScript } from '../connectors/ssh.connector'
import {
  executeScriptRun,
  getScriptRunDetail,
  prepareScriptRun,
  saveScriptDefinition
} from './script.service'

const baseInput: ScriptInput = {
  name: '检查脚本',
  connectionId: 'conn-ssh',
  interpreter: 'bash',
  content: 'echo ok\n',
  args: [],
  workdir: '',
  timeoutMs: 60_000
}

function hashFor(content: string): string {
  return scriptContentHash({ ...baseInput, content })
}

function savedScript(overrides: Partial<ScriptDefinition> = {}): ScriptDefinition {
  return {
    id: 's1',
    name: '检查脚本',
    connectionId: 'conn-ssh',
    interpreter: 'bash',
    content: baseInput.content,
    args: [],
    workdir: '',
    timeoutMs: 60_000,
    version: 1,
    contentHash: hashFor(baseInput.content),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

async function waitForDetail(runId: string) {
  for (let i = 0; i < 100; i += 1) {
    const detail = getScriptRunDetail(runId)
    if (detail && detail.status !== 'running') return detail
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('运行未在预期时间内结束')
}

describe('脚本两阶段审批', () => {
  beforeEach(() => {
    state.connection = {
      id: 'conn-ssh',
      name: 'D2 SSH',
      type: 'ssh',
      host: '127.0.0.1',
      port: 22022,
      username: 'ops',
      database: '',
      env: 'test',
      readonly: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    state.saved = null
    state.startResult = {
      stdout: '',
      stderr: '',
      truncated: false,
      timedOut: false,
      cancelled: false,
      exitCode: 0,
      signal: null
    }
    state.captured.runs.length = 0
    state.captured.audits.length = 0
    vi.mocked(prepareSshScript).mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('prepare 只生成预览，不建立 SSH 连接', async () => {
    const preview = await prepareScriptRun({ origin: 'ui', definition: baseInput })
    expect(preview.connectionName).toBe('D2 SSH')
    expect(preview.env).toBe('test')
    expect(preview.content).toBe(baseInput.content)
    expect(preview.contentHash).toHaveLength(64)
    expect(prepareSshScript).not.toHaveBeenCalled()
  })

  it('预览过期后拒绝执行', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const preview = await prepareScriptRun({ origin: 'ui', definition: baseInput })
    vi.setSystemTime(new Date('2026-01-01T00:01:01.000Z'))
    await expect(executeScriptRun({ previewId: preview.previewId })).rejects.toThrow('预览已过期')
  })

  it('生产连接必须输入正确的连接名', async () => {
    state.connection = { ...state.connection, env: 'prod' }
    const preview = await prepareScriptRun({ origin: 'ui', definition: baseInput })

    await expect(
      executeScriptRun({ previewId: preview.previewId, confirmedName: 'D2' })
    ).rejects.toThrow('生产连接需输入连接名确认')

    const second = await prepareScriptRun({ origin: 'ui', definition: baseInput })
    const { runId } = await executeScriptRun({
      previewId: second.previewId,
      confirmedName: 'D2 SSH'
    })
    const detail = await waitForDetail(runId)
    expect(detail.status).toBe('succeeded')
  })

  it('保存脚本在预览后被修改则拒绝执行', async () => {
    state.saved = savedScript()
    const preview = await prepareScriptRun({ origin: 'ui', scriptId: 's1' })
    state.saved = savedScript({ version: 2, content: 'echo changed\n', contentHash: hashFor('echo changed\n') })

    await expect(executeScriptRun({ previewId: preview.previewId })).rejects.toThrow('脚本已变更')
  })

  it('Agent 预览缺少审批标识时拒绝执行', async () => {
    const preview = await prepareScriptRun({ origin: 'agent', definition: baseInput })
    await expect(executeScriptRun({ previewId: preview.previewId })).rejects.toThrow('缺少审批标识')
  })

  it('非 SSH 连接在 prepare 阶段拒绝', async () => {
    state.connection = { ...state.connection, type: 'mysql' }
    await expect(prepareScriptRun({ origin: 'ui', definition: baseInput })).rejects.toThrow('不是 SSH 类型')
  })

  it('保存脚本同样校验连接类型与解释器', async () => {
    state.connection = { ...state.connection, type: 'mysql' }
    await expect(saveScriptDefinition(baseInput)).rejects.toThrow('不是 SSH 类型')

    state.connection = { ...state.connection, type: 'ssh' }
    await expect(
      saveScriptDefinition({ ...baseInput, interpreter: 'zsh' as never })
    ).rejects.toThrow('解释器不受支持')
  })

  it('同一个预览不能执行两次', async () => {
    const preview = await prepareScriptRun({ origin: 'ui', definition: baseInput })
    await executeScriptRun({ previewId: preview.previewId })
    await expect(executeScriptRun({ previewId: preview.previewId })).rejects.toThrow('预览不存在或已执行')
  })

  it('执行成功后提供运行详情，验证脚本结果单列', async () => {
    const preview = await prepareScriptRun({
      origin: 'ui',
      definition: baseInput,
      verify: { interpreter: 'sh', content: 'true', timeoutMs: 1_000 }
    })
    const { runId } = await executeScriptRun({ previewId: preview.previewId })
    const detail = await waitForDetail(runId)

    expect(detail.status).toBe('succeeded')
    expect(detail.exitCode).toBe(0)
    expect(detail.verifyStatus).toBe('passed')
    expect(detail.origin).toBe('ui')

    await vi.waitFor(() => {
      expect(state.captured.runs).toHaveLength(1)
      expect(state.captured.audits).toHaveLength(1)
    })
    expect(state.captured.runs[0]).toMatchObject({ id: runId, cleanupWarning: null })
    expect(state.captured.audits[0]).toMatchObject({
      tool: 'ops_ssh_run_script',
      status: 'ok',
      approval: 'not_required',
      connectionId: 'conn-ssh'
    })
    expect(state.captured.audits[0].args).not.toContain(baseInput.content)
  })

  it('Agent 审批通过后审计记录 allowed 与审批 id', async () => {
    const preview = await prepareScriptRun({ origin: 'agent', definition: baseInput })
    const { runId } = await executeScriptRun({ previewId: preview.previewId, approvalId: 'approval-1' })
    await waitForDetail(runId)
    await vi.waitFor(() => expect(state.captured.audits).toHaveLength(1))

    expect(state.captured.audits[0]).toMatchObject({ approval: 'allowed', status: 'error', error: '验证脚本未通过或未提供' })
    expect(state.captured.audits[0].args).toContain('检查脚本')
    expect(archive).toHaveBeenCalledWith(runId, 'approval-1', preview)
  })

  it('归档失败拒绝执行，危险主脚本和验证脚本不能进入审批', async () => {
    const preview = await prepareScriptRun({ origin: 'agent', definition: baseInput })
    archive.mockRejectedValueOnce(Error('disk'))
    await expect(executeScriptRun({ previewId: preview.previewId, approvalId: '1' })).rejects.toThrow('归档')
    await expect(prepareScriptRun({ origin: 'agent', definition: { ...baseInput, content: 'sudo' } })).rejects.toThrow('危险')
    await expect(prepareScriptRun({ origin: 'agent', definition: baseInput,
      verify: { content: 'rm', interpreter: 'sh', timeoutMs: 5000 } })).rejects.toThrow('危险')
    expect(state.captured.runs).toHaveLength(0)
  })
})
