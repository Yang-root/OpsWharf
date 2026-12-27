import { describe, expect, it, vi } from 'vitest'
import type { Client } from 'ssh2'
import type { DeploymentExecutor } from './deployment-executor'
import {
  probeHostProfileHost,
  runHostProfileTemplate,
  type HostProfileProbeRequest
} from './host-profile.connector'
import type { SshTarget } from './ssh.connector'

const request: HostProfileProbeRequest = {
  sections: ['system', 'network'],
  maxItems: 30
}

function executorReturning(result: Record<string, unknown>): DeploymentExecutor {
  return {
    run: vi.fn(async () => ({
      exitCode: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
      cancelled: false,
      truncated: false,
      ...result
    }))
  } as unknown as DeploymentExecutor
}

const target: SshTarget = {
  host: '10.0.0.8',
  port: 22,
  username: 'ops',
  password: '',
  privateKey: '',
  passphrase: '',
  hostKeyFingerprint: ''
}

describe('136 主机画像 Connector：模板返回与 Python 缺失处理', () => {
  it('固定模板调用 /usr/bin/python3 -I -X utf8 -c，解析单行 JSON；Python 缺失返回明确原因', async () => {
    const payload = { version: 1, sections: ['system'], data: { system: { hostname: 'host-1' } }, warnings: [], truncated: false }
    const executor = executorReturning({ stdout: JSON.stringify(payload) + '\n' })
    const ok = await runHostProfileTemplate(executor, request, 5000, new AbortController().signal)
    expect(ok).toEqual({ ok: true, data: payload })
    const call = (executor.run as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(call[0]).toBe('/usr/bin/python3')
    expect(call[1]).toEqual(['-I', '-X', 'utf8', '-c', expect.any(String)])
    expect(JSON.parse(call[4])).toEqual({ sections: ['system', 'network'], maxItems: 30 })

    const missing = executorReturning({
      exitCode: 127,
      stderr: 'python3: not found'
    })
    const result = await runHostProfileTemplate(missing, request, 5000, new AbortController().signal)
    expect(result).toMatchObject({ ok: false, pythonMissing: true })
    if (!result.ok) expect(result.reason).toContain('/usr/bin/python3')
  })

  it('多行回执/超大回执/超时均拒绝；probe 层 Python 缺失抛出明确错误；已取消信号直接抛 AbortError', async () => {
    await expect(
      runHostProfileTemplate(
        executorReturning({ stdout: '{"a":1}\n{"b":2}\n' }),
        request,
        5000,
        new AbortController().signal
      )
    ).rejects.toThrow(/格式异常/)
    await expect(
      runHostProfileTemplate(
        executorReturning({ stdout: 'x'.repeat(65 * 1024) }),
        request,
        5000,
        new AbortController().signal
      )
    ).rejects.toThrow(/超限/)
    await expect(
      runHostProfileTemplate(
        executorReturning({ stdout: '', timedOut: true }),
        request,
        5000,
        new AbortController().signal
      )
    ).rejects.toThrow(/超时/)

    const connect = vi.fn(async () => ({} as Client))
    const createExecutor = vi.fn(() =>
      executorReturning({ exitCode: 127, stderr: 'python3: not found' })
    )
    await expect(
      probeHostProfileHost(target, request, new AbortController().signal, 5000, {
        connect,
        createExecutor
      })
    ).rejects.toThrow(/缺少 \/usr\/bin\/python3/)
    expect(createExecutor).toHaveBeenCalledTimes(1)

    const ac = new AbortController()
    ac.abort()
    await expect(
      probeHostProfileHost(target, request, ac.signal, 5000, { connect, createExecutor })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(connect).toHaveBeenCalledTimes(1)
  })
})
