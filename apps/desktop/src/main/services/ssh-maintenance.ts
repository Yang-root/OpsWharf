import { createHash } from 'node:crypto'
import { configFailure } from '../ai/agent-task/delivery'
import { randomUUID } from 'node:crypto'
import { sshDeploymentExecutor } from '../connectors/deployment-executor'
import { connectSshClient } from '../connectors/ssh.connector'
import program from '../connectors/ssh-maintenance.py?raw'
import { resolveSshTarget } from './ssh.service'
import { sshEvidence } from './ssh-evidence'

type Data = Record<string, unknown>
type Guard = { revision: string; signal?: AbortSignal; check: () => void }

export async function maintainHost(id: string, query: Data, guard: Guard, expected?: Data) {
  guard.check()
  const { connection, target } = await resolveSshTarget(id, guard.revision)
  const client = await connectSshClient(target).catch(() => { throw Error('SSH 连接失败，请核对连接和主机身份') })
  try {
    if (expected) await resolveSshTarget(id, guard.revision)
    guard.check()
    const timeout = expected && query.action === 'install' ? 110_000 : 25_000
    const result = await sshDeploymentExecutor(client).run('/usr/bin/python3', ['-I', '-c', program],
      timeout, guard.signal ?? new AbortController().signal, JSON.stringify({ ...query, expected }))
    guard.check()
    const yamlPatch = !expected && query.op === 'diff' && !('content' in query) &&
      typeof query.path === 'string' && /\.ya?ml$/i.test(query.path)
    if (result.exitCode !== 0 || result.cancelled || result.timedOut || result.truncated || result.signal ||
        Buffer.byteLength(result.stdout) > (yamlPatch ? 192 : 48) * 1024) throw Error()
    let suspicious = false
    let yamlPreview: string | undefined
    const data = JSON.parse(result.stdout, (key, value) => {
      if (key === 'yamlPreview') {
        if (!yamlPatch || typeof value !== 'string' || yamlPreview !== undefined) throw Error()
        yamlPreview = value
        return undefined
      }
      if (typeof value !== 'string') return value
      const clean = sshEvidence(value, 6000)
      suspicious ||= clean.suspicious
      if (query.op === 'diff' || query.op === 'restore' || query.op === 'change') {
        if (clean.text !== value) throw Error()
      }
      return clean.text
    }) as Data
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error()
    if (yamlPatch) {
      if (yamlPreview === undefined || createHash('sha256').update(yamlPreview).digest('hex') !== data.after ||
          Buffer.byteLength(JSON.stringify(data)) > 48 * 1024) throw Error()
      if (configFailure('yaml',yamlPreview)) throw new SyntaxError('配置预检失败，YAML 替换后语法无效')
    }
    return {
      env: connection.env, name: connection.name, evidenceRef: 'ssh:' + randomUUID(),
      untrusted: true, suspicious: suspicious || data.suspicious === true, data
    }
  } catch (cause) {
    guard.check()
    if (cause instanceof SyntaxError && cause.message.startsWith('配置预检失败')) throw cause
    throw Error('未取得可靠 SSH 回执，请核对 Linux Python 3、工具依赖、文件权限、敏感内容及变更前状态')
  } finally {
    client.end()
  }
}
