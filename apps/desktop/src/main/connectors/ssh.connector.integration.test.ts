import { describe, expect, it } from 'vitest'
import {
  closeSshSession,
  connectSsh,
  listSshDir,
  readSshMetrics,
  testSshConnection,
  type SshTarget
} from './ssh.connector'

const enabled = process.env.OPS_TEST_SSH === '1'

const target: SshTarget = {
  host: process.env.OPS_TEST_SSH_HOST ?? '127.0.0.1',
  port: Number(process.env.OPS_TEST_SSH_PORT ?? '2222'),
  username: process.env.OPS_TEST_SSH_USER ?? 'ops',
  password: process.env.OPS_TEST_SSH_PASSWORD ?? 'ops_test_pwd',
  privateKey: '',
  passphrase: ''
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('等待输出超时')
}

describe.skipIf(!enabled)('ssh connector 集成（真实 sshd）', () => {
  it('测试连接成功', async () => {
    await expect(testSshConnection(target)).resolves.toBeUndefined()
  }, 20_000)

  it('打开 shell 并完成命令往返', async () => {
    let output = ''
    const session = await connectSsh(
      target,
      { cols: 100, rows: 30 },
      {
        onData: (chunk) => {
          output += chunk.toString('utf8')
        },
        onClose: () => {}
      }
    )

    try {
      session.stream.write('echo ops-ssh-ok\n')
      await waitFor(() => output.includes('ops-ssh-ok'))
      expect(output).toContain('ops-ssh-ok')
    } finally {
      closeSshSession(session)
    }
  }, 20_000)

  it('SFTP 列目录并采集指标', async () => {
    const session = await connectSsh(
      target,
      { cols: 100, rows: 30 },
      { onData: () => {}, onClose: () => {} }
    )

    try {
      expect(session.sftp).not.toBeNull()
      expect(session.homePath).toBeTruthy()

      const listing = await listSshDir(session.sftp, '/')
      expect(listing.path).toBe('/')
      expect(listing.entries.some((entry) => entry.name === 'etc' && entry.type === 'dir')).toBe(true)

      const metrics = await readSshMetrics(session.client)
      expect(metrics.cpuCount).toBeGreaterThan(0)
      expect(metrics.memoryTotal).toBeGreaterThan(0)
      expect(metrics.diskTotal).toBeGreaterThan(0)
    } finally {
      closeSshSession(session)
    }
  }, 20_000)

  it('错误密码返回认证失败', async () => {
    await expect(testSshConnection({ ...target, password: 'wrong-password' })).rejects.toThrow('认证失败')
  }, 20_000)

  it('SFTP 不可用时提示仅终端模式', async () => {
    await expect(listSshDir(null, '/')).rejects.toThrow('仅终端模式')
  })
})
