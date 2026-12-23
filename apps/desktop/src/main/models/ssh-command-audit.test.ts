import { describe, expect, it, vi } from 'vitest'
import type { ScriptRunPreview } from '../../shared/api'
import { archiveAgentCommand } from './ssh-command-audit'

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(async () => true), encrypt: vi.fn(async (_value: string) => Buffer.from('encrypted')),
  write: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getPath: () => 'isolated' },
  safeStorage: { isAsyncEncryptionAvailable: mocks.enabled, getSelectedStorageBackend: () => 'test',
    encryptStringAsync: mocks.encrypt }
}))
vi.mock('node:fs/promises', () => ({ mkdir: vi.fn(), writeFile: mocks.write }))
const id = '00000000-0000-4000-a000-000000000000'
const preview = { content: 'echo local-value', args: ['a'], workdir: 'tmp',
  verify: { content: 'test -s file.txt' } } as ScriptRunPreview

describe('经审批脚本的加密审计', () => {
  it('加密不可用或标识无效时禁止落盘', async () => {
    mocks.enabled.mockResolvedValueOnce(false)
    await expect(archiveAgentCommand(id, 'approval', preview)).rejects.toThrow('加密')
    await expect(archiveAgentCommand('../path', 'approval', preview)).rejects.toThrow('标识')
    expect(mocks.write).not.toHaveBeenCalled()
  })
  it('加密包含主脚本、验证、参数和审批信息，独占写入只使用密文', async () => {
    await archiveAgentCommand(id, 'approval', preview)
    expect(JSON.parse(mocks.encrypt.mock.calls[0][0])).toMatchObject({ runId: id, approvalId: 'approval', preview })
    expect(mocks.write).toHaveBeenCalledWith(expect.stringContaining(id + '.enc'), Buffer.from('encrypted'), {
      flag: 'wx', mode: 0o600
    })
    expect(JSON.stringify(mocks.write.mock.calls)).not.toContain('local-value')
  })
})
