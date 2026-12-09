import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ScriptInput } from '../../shared/api'
import type { SshTarget } from '../connectors/ssh.connector'
import type { StoredConnection } from '../models/connection.repository'

const enabled = process.env.OPS_TEST_SSH === '1'
const paths = vi.hoisted(() => ({ userData: '' }))
const targetState = vi.hoisted(() => ({
  connection: null as unknown as StoredConnection,
  target: null as unknown as SshTarget
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

vi.mock('./ssh.service', () => ({
  resolveSshTarget: vi.fn(async () => ({
    connection: targetState.connection,
    target: targetState.target
  }))
}))

vi.mock('../models/connection.repository', () => ({
  readConnections: vi.fn(async () => [targetState.connection])
}))

import { readScriptRun } from '../models/script-run.repository'
import {
  cancelScriptRun,
  executeScriptRun,
  getScriptRun,
  listScriptRuns,
  prepareScriptRun,
  saveScriptDefinition,
  waitForScriptRun
} from './script.service'

const connection: StoredConnection = {
  id: 'd2-ssh',
  name: 'D2 SSH',
  type: 'ssh',
  host: process.env.OPS_TEST_SSH_HOST ?? '127.0.0.1',
  port: Number(process.env.OPS_TEST_SSH_PORT ?? '22022'),
  username: process.env.OPS_TEST_SSH_USER ?? 'ops',
  database: '',
  env: 'test',
  readonly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z'
}

const target: SshTarget = {
  host: connection.host,
  port: connection.port,
  username: connection.username,
  password: process.env.OPS_TEST_SSH_PASSWORD ?? 'ops_test_pwd',
  privateKey: '',
  passphrase: ''
}

function definition(overrides: Partial<ScriptInput> = {}): ScriptInput {
  return {
    name: `T10-${Date.now()}`,
    connectionId: connection.id,
    interpreter: 'bash',
    content: 'echo OPSWHARF-T10-OK\n',
    args: [],
    workdir: '',
    timeoutMs: 30_000,
    ...overrides
  }
}

async function run(
  input: ScriptInput,
  options: {
    verify?: { interpreter: 'bash'; content: string; timeoutMs: number }
    confirmedName?: string
    scriptId?: string
  } = {}
) {
  const preview = await prepareScriptRun({
    origin: 'ui',
    ...(options.scriptId ? { scriptId: options.scriptId } : { definition: input }),
    ...(options.verify ? { verify: options.verify } : {})
  })
  const { runId } = await executeScriptRun({
    previewId: preview.previewId,
    ...(options.confirmedName ? { confirmedName: options.confirmedName } : {})
  })
  await waitForScriptRun(runId)
  const detail = await getScriptRun(runId)
  if (!detail) throw new Error('运行详情缺失')
  return { preview, runId, detail }
}

describe.skipIf(!enabled)('044 T10 D2 真实验收', () => {
  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'opswharf-t10-'))
    targetState.connection = { ...connection }
    targetState.target = { ...target }
  })

  afterAll(async () => {
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  })

  it('P1 保存脚本、两阶段执行、历史与审计', async () => {
    const saved = await saveScriptDefinition(definition())
    const { preview, runId, detail } = await run(definition(), { scriptId: saved.id })

    expect(preview.connectionName).toBe('D2 SSH')
    expect(preview.contentHash).toHaveLength(64)
    expect(detail.status).toBe('succeeded')
    expect(detail.exitCode).toBe(0)
    expect(detail.stdout).toContain('OPSWHARF-T10-OK')
    expect(detail.cleanupWarning).toBeNull()

    const history = await listScriptRuns({ connectionId: connection.id, limit: 20 })
    expect(history.map((item) => item.id)).toContain(runId)
    await expect(readScriptRun(runId)).resolves.toMatchObject({ id: runId, stdout: expect.stringContaining('OPSWHARF-T10-OK') })

    const audit = await readFile(join(paths.userData, 'ai-audit.jsonl'), 'utf8')
    expect(audit).toContain('ops_ssh_run_script')
    expect(audit).not.toContain('OPSWHARF-T10-OK')
  }, 60_000)

  it('P2 参数按字面量传递，不产生命令注入', async () => {
    const marker = `OPSWHARF-T10-INJECT-${Date.now()}`
    const { detail } = await run(
      definition({
        content: 'printf "%s\\n" "$@"\n',
        args: ['a b', `$(touch /tmp/${marker})`, "it's", 'x;y']
      })
    )

    expect(detail.status).toBe('succeeded')
    expect(detail.stdout.trim().split('\n')).toEqual(['a b', `$(touch /tmp/${marker})`, "it's", 'x;y'])

    const check = await run(definition({ content: `test ! -e /tmp/${marker} && echo SAFE\n` }))
    expect(check.detail.stdout).toContain('SAFE')
  }, 60_000)

  it('P3 工作目录在 home 内生效，符号链接逃逸被拒绝', async () => {
    await run(definition({ content: 'mkdir -p t10-workdir\n' }))
    const inside = await run(definition({ content: 'pwd\n', workdir: 't10-workdir' }))
    expect(inside.detail.status).toBe('succeeded')
    expect(inside.detail.stdout.trim()).toMatch(/\/t10-workdir$/)

    await run(definition({ content: 'ln -sfn /tmp t10-link\n' }))
    const escape = await run(definition({ content: 'pwd\n', workdir: 't10-link' }))
    expect(escape.detail.status).toBe('failed')
    expect(escape.detail.stderr).toContain('工作目录越出 home')
  }, 60_000)

  it('P4 超时终止并标记 timedout', async () => {
    const started = Date.now()
    const { detail } = await run(definition({ content: 'sleep 30\n', timeoutMs: 1_500 }))
    expect(detail.status).toBe('timedout')
    expect(Date.now() - started).toBeLessThan(20_000)
  }, 60_000)

  it('P5 运行中取消标记 cancelled', async () => {
    const preview = await prepareScriptRun({
      origin: 'ui',
      definition: definition({ content: 'sleep 30\n', timeoutMs: 60_000 })
    })
    const { runId } = await executeScriptRun({ previewId: preview.previewId })
    await new Promise((resolve) => setTimeout(resolve, 800))
    await cancelScriptRun(runId)
    await waitForScriptRun(runId)
    const detail = await getScriptRun(runId)
    expect(detail?.status).toBe('cancelled')
  }, 60_000)

  it('P6 超过 256KB 输出截断并标记', async () => {
    const { detail } = await run(
      definition({ content: "head -c 600000 /dev/zero | tr '\\0' x\n", timeoutMs: 30_000 })
    )
    expect(detail.status).toBe('succeeded')
    expect(detail.outputTruncated).toBe(true)
    expect(detail.stdout.length).toBeLessThanOrEqual(32 * 1024)
  }, 60_000)

  it('P7 验证脚本通过/失败单独记录', async () => {
    const passed = await run(definition({ content: 'true\n' }), {
      verify: { interpreter: 'bash', content: 'exit 0\n', timeoutMs: 5_000 }
    })
    expect(passed.detail.status).toBe('succeeded')
    expect(passed.detail.verifyStatus).toBe('passed')

    const failed = await run(definition({ content: 'true\n' }), {
      verify: { interpreter: 'bash', content: 'echo VERIFY-FAIL; exit 1\n', timeoutMs: 5_000 }
    })
    expect(failed.detail.status).toBe('succeeded')
    expect(failed.detail.verifyStatus).toBe('failed')
    expect(failed.detail.verifyOutput).toContain('VERIFY-FAIL')
  }, 60_000)

  it('P8 运行结束后清理远端运行目录', async () => {
    const first = await run(definition({ content: 'echo CLEANUP\n' }))
    const check = await run(
      definition({
        content: `test ! -d "$HOME/.opswharf/runs/${first.runId}" && echo REMOTE-CLEAN\n`
      })
    )
    expect(check.detail.stdout).toContain('REMOTE-CLEAN')
  }, 60_000)

  it('P9 生产连接必须输入正确连接名', async () => {
    targetState.connection = { ...targetState.connection, env: 'prod' }
    try {
      const preview = await prepareScriptRun({ origin: 'ui', definition: definition() })
      expect(preview.env).toBe('prod')

      await expect(
        executeScriptRun({ previewId: preview.previewId, confirmedName: 'wrong' })
      ).rejects.toThrow('生产连接需输入连接名确认')

      const second = await prepareScriptRun({ origin: 'ui', definition: definition() })
      const { runId } = await executeScriptRun({
        previewId: second.previewId,
        confirmedName: 'D2 SSH'
      })
      await waitForScriptRun(runId)
      const detail = await getScriptRun(runId)
      expect(detail?.status).toBe('succeeded')
    } finally {
      targetState.connection = { ...connection }
    }
  }, 60_000)
})
