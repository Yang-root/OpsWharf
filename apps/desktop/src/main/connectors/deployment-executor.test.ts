import { describe, expect, it, vi } from 'vitest'
import type { Client } from 'ssh2'
import { localDeploymentExecutor, sshDeploymentExecutor } from './deployment-executor'
import { startSshScript } from './ssh.connector'

vi.mock('./ssh.connector', async original => ({
  ...await original<typeof import('./ssh.connector')>(), startSshScript: vi.fn()
}))

describe('106 固定命令适配器', () => {
  it('本机无 shell，限制输出并保留退出码', async () => {
    const result = await localDeploymentExecutor.run(process.execPath,
      ['-e', 'process.stdout.write("A".repeat(80000));process.exitCode=3'], 5000, new AbortController().signal)
    expect(result.exitCode).toBe(3)
    expect(result.truncated).toBe(true)
    expect(result.stdout.length).toBe(65536)
  })
  it('本机超时和主动取消分别标记', async () => {
    const controller = new AbortController()
    const args = ['-e', 'setTimeout(()=>{}, 5000)']
    expect((await localDeploymentExecutor.run(process.execPath, args, 50, controller.signal)).timedOut).toBe(true)
    const pending = localDeploymentExecutor.run(process.execPath, args, 5000, controller.signal)
    controller.abort()
    expect((await pending).cancelled).toBe(true)
    await expect(localDeploymentExecutor.run(process.execPath, args, 5000, controller.signal)).rejects.toThrow()
  })
  it('SSH 字面量转义及通道取消', async () => {
    const controller = new AbortController()
    const cancel = vi.fn()
    vi.mocked(startSshScript).mockReturnValueOnce({
      cancel, done: Promise.resolve({ stdout:'', stderr:'', cancelled:true, truncated:false, timedOut:false, exitCode:null, signal:null })
    })
    const result = sshDeploymentExecutor({} as Client).run('python3', ["a'b"], 5000, controller.signal)
    controller.abort()
    expect(cancel).toHaveBeenCalledOnce()
    expect((await result).cancelled).toBe(true)
    expect(vi.mocked(startSshScript).mock.calls[0][1].command).toBe("'python3' 'a'\\''b'")
  })
  it('SSH 通道尚未建立时取消也能结束等待', async () => {
    const controller = new AbortController()
    const cancel = vi.fn()
    vi.mocked(startSshScript).mockReturnValueOnce({ cancel, done: new Promise(() => {}) })
    const result = sshDeploymentExecutor({} as Client).run('python3', [], 720000, controller.signal)
    controller.abort()
    await expect(result).rejects.toThrow('已取消')
    expect(cancel).toHaveBeenCalledOnce()
  })
})
