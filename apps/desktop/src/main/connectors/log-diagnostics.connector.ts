import { connectSshClient, type SshTarget } from './ssh.connector'
import { sshDeploymentExecutor, type DeploymentExecutor } from './deployment-executor'
import program from './log-diagnostics.py?raw'

export interface LogProbe {
  source: 'unit' | 'kernel' | 'file' | 'docker'
  name: string
  tail: number
  since?: number
  until?: number
}

export async function runLogProbe(executor: DeploymentExecutor, query: LogProbe, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  const { source, name, tail, since, until } = query
  const result = await executor.run('/usr/bin/python3', ['-I', '-X', 'utf8', '-c', program], 12000,
    signal, JSON.stringify({source,name,tail,since,until})).catch(() => {
      throw Error('日志采集通道异常，未取得完整回执')
    })
  signal.throwIfAborted()
  if (result.cancelled) throw Error('日志采集已取消')
  if (result.timedOut) throw Error('日志采集超时')
  if (result.truncated || result.exitCode === 13 || Buffer.byteLength(result.stdout) > 196609)
    throw Error('日志采集超限，请缩小行数或时间范围')
  if (result.exitCode === 127) throw Error('目标主机缺少 Python 3')
  if (result.exitCode === 11) throw Error('日志读取权限不足')
  if (result.exitCode === 12) throw Error('目标日志或固定工具不存在')
  if (result.exitCode === 14) throw Error('日志路径不安全或不是普通文本文件')
  if (result.exitCode !== 0 || result.signal) throw Error('日志读取失败，请核对服务、工具与读取权限')
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw Error('日志回执格式无效')
  }
}

export async function readLogProbe(target: SshTarget, query: LogProbe, signal: AbortSignal) {
  const deadline = AbortSignal.timeout(20000)
  const active = AbortSignal.any([signal, deadline])
  active.throwIfAborted()
  const client = await connectSshClient(target, active).catch(() => {
    throw Error(signal.aborted ? '日志采集已取消' : deadline.aborted ? '日志采集超时' : '日志采集 SSH 连接失败')
  })
  const stop = () => client.destroy()
  active.addEventListener('abort',stop,{once:true})
  try {
    return await runLogProbe(sshDeploymentExecutor(client),query,active)
  } catch (error) {
    if (active.aborted) throw Error(signal.aborted ? '日志采集已取消' : '日志采集超时')
    throw error
  } finally {
    active.removeEventListener('abort',stop)
    client.end()
  }
}
