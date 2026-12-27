import { spawn } from 'node:child_process'
import type { Client } from 'ssh2'
import { posixQuote, startSshScript, type SshScriptResult } from './ssh.connector'

export interface DeploymentExecutor {
  run(file: string, args: readonly string[], timeoutMs: number, signal: AbortSignal, stdin?: string): Promise<SshScriptResult>
}

export function sshDeploymentExecutor(client: Client): DeploymentExecutor {
  return {
    async run(file, args, timeoutMs, signal, stdin) {
      signal.throwIfAborted()
      const command = [file, ...args].map(posixQuote).join(' ')
      const handle = startSshScript(client, { command, timeoutMs, ...(stdin !== undefined && { stdin }) })
      // 覆盖 exec 通道建立前的等待，避免建连迟到后继续执行。
      let timer: NodeJS.Timeout | undefined
      let onCancel: () => void
      const aborted = new Promise<never>((_, reject) => {
        onCancel = () => reject(new Error('SSH 命令已取消，执行结果待核对'))
      })
      const cancel = () => { handle.cancel(); onCancel() }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            handle.cancel()
            reject(new Error('SSH 命令超时，执行结果待核对'))
          }, timeoutMs + 2000)
        })
        return await Promise.race([handle.done, deadline, aborted])
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
      }
    }
  }
}

/** 仅供主进程的固定命令模板使用，不向 IPC 或模型提供命令入口。 */
export const localDeploymentExecutor: DeploymentExecutor = {
  async run(file, args, timeoutMs, signal) {
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const child = spawn(file, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const out: Buffer[] = []
      const err: Buffer[] = []
      let remaining = 64 * 1024
      let truncated = false
      let timedOut = false
      let cancelled = false
      function collect(target: Buffer[], chunk: Buffer) {
        if (chunk.length > remaining) truncated = true
        if (remaining <= 0) return
        target.push(chunk.subarray(0, remaining))
        remaining -= Math.min(remaining, chunk.length)
      }
      child.stdout.on('data', chunk => collect(out, chunk))
      child.stderr.on('data', chunk => collect(err, chunk))
      const stop = () => {
        child.kill('SIGKILL')
        child.stdout.destroy()
        child.stderr.destroy()
      }
      const cancel = () => { cancelled = true; stop() }
      const timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
      signal.addEventListener('abort', cancel, { once: true })
      child.once('error', reject)
      child.once('close', (exitCode, exitSignal) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        resolve({ stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(),
          exitCode, signal: exitSignal, timedOut, cancelled, truncated })
      })
    })
  }
}
