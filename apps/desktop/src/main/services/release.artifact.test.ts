import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReleaseApplication } from '../../shared/api'

interface FakeResponse {
  stdout?: string
  stderr?: string
  exitCode: number
}

class FakeStream extends EventEmitter {
  stderr = new EventEmitter()
  stdin = ''
  done = false
  onEnd: (() => void) | null = null

  end(value?: string): void {
    this.stdin = value ?? ''
    state.loginStdin = this.stdin
    this.onEnd?.()
  }

  signal(): void {}

  close(): void {
    this.finish({ exitCode: 1 })
  }

  finish(response: FakeResponse): void {
    if (this.done) return
    this.done = true
    if (response.stdout) this.emit('data', Buffer.from(response.stdout))
    if (response.stderr) this.stderr.emit('data', Buffer.from(response.stderr))
    this.emit('close', response.exitCode)
  }
}

const state = vi.hoisted(() => ({
  secret: 'registry-password',
  inspectResults: {} as Record<string, string | null>,
  commands: [] as string[],
  pulled: [] as string[],
  loginStdin: '',
  failLogin: false
}))

vi.mock('../connectors/ssh.connector', () => ({
  posixQuote: (value: string) => `'${value.replace(/'/g, "'\\''")}'`,
  connectSshClient: vi.fn(async () => ({
    exec: (command: string, callback: (error: Error | null, stream: unknown) => void) => {
      state.commands.push(command)
      const stream = new FakeStream()
      const respond = (): void => {
        if (command.includes('docker login')) {
          stream.finish({
            stdout: state.failLogin ? '' : 'Login Succeeded',
            stderr: state.failLogin ? 'unauthorized' : '',
            exitCode: state.failLogin ? 1 : 0
          })
          return
        }
        if (command.includes('docker pull')) {
          const image = command.match(/docker pull '([^']+)'/)?.[1] ?? ''
          if (image) {
            state.pulled.push(image)
            state.inspectResults[image] = `sha256:${'c'.repeat(64)}`
          }
          stream.finish({ stdout: 'pulled', exitCode: 0 })
          return
        }
        const image = command.match(/image inspect --format '\{\{\.Id\}\}' '([^']+)'/)?.[1] ?? ''
        const digest = state.inspectResults[image] ?? null
        stream.finish({
          stdout: digest ?? '',
          stderr: digest ? '' : `Error: No such image: ${image}`,
          exitCode: digest ? 0 : 1
        })
      }
      if (command.includes('--password-stdin')) stream.onEnd = respond
      callback(null, stream)
      if (!command.includes('--password-stdin')) setTimeout(respond, 0)
    },
    end: vi.fn()
  }))
}))

vi.mock('./ssh.service', () => ({
  resolveSshTarget: vi.fn(async () => ({
    connection: { id: 'conn-1' },
    target: { host: '127.0.0.1', port: 22, username: 'ops' }
  }))
}))

vi.mock('../models/secret.store', () => ({
  getSecret: vi.fn(async () => state.secret || null)
}))

import {
  assertImageDigestsUnchanged,
  verifyReleaseImages
} from './release.artifact'

function application(overrides: Partial<ReleaseApplication> = {}): ReleaseApplication {
  return {
    id: 'app-1',
    name: '订单服务',
    description: '',
    env: 'test',
    connectionId: 'conn-1',
    project: 'shop',
    composeContent: 'services:\n  app:\n    image: nginx:${IMAGE_TAG}\n',
    envVars: [],
    health: { type: 'compose', windowMs: 60_000, intervalMs: 3_000 },
    artifactEnvKey: 'IMAGE_TAG',
    autoRollback: false,
    webhookProd: false,
    tagPatterns: [],
    registry: { url: 'registry.example.com', username: 'robot', pull: true },
    verifyImages: true,
    hasRegistrySecret: true,
    migrationNote: '',
    observation: {
      enabled: false,
      windowSec: 300,
      intervalSec: 15,
      httpUrl: '',
      maxErrorRatePercent: 5,
      maxLatencyMs: 2000,
      errorKeywords: ['ERROR']
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

beforeEach(() => {
  state.secret = 'registry-password'
  state.inspectResults = {}
  state.commands = []
  state.pulled = []
  state.loginStdin = ''
  state.failLogin = false
})

describe('发布制品校验', () => {
  it('未开启 verifyImages 时跳过且不连接目标机', async () => {
    const checks = await verifyReleaseImages(application({ verifyImages: false }), ['nginx:v1'])
    expect(checks).toEqual([
      { image: 'nginx:v1', digest: null, status: 'skipped', detail: '未开启制品校验' }
    ])
    expect(state.commands).toHaveLength(0)
  })

  it('镜像存在时记录 digest', async () => {
    const digest = `sha256:${'a'.repeat(64)}`
    state.inspectResults['nginx:v1'] = digest
    const checks = await verifyReleaseImages(application(), ['nginx:v1'])
    expect(checks[0]).toMatchObject({ image: 'nginx:v1', digest, status: 'found' })
  })

  it('镜像缺失且未开启拉取时标记 missing', async () => {
    const checks = await verifyReleaseImages(
      application({ registry: { url: 'registry.example.com', username: 'robot', pull: false } }),
      ['nginx:v1']
    )
    expect(checks[0]).toMatchObject({ status: 'missing', digest: null })
    expect(state.pulled).toEqual([])
  })

  it('缺失时用 stdin 登录并拉取，密码不进入命令', async () => {
    const checks = await verifyReleaseImages(application(), ['nginx:v1'])
    expect(checks[0]?.status).toBe('pulled')
    expect(state.pulled).toEqual(['nginx:v1'])
    const login = state.commands.find((command) => command.includes('docker login'))
    expect(login).toBeTruthy()
    expect(login).not.toContain('registry-password')
    expect(state.loginStdin).toContain('registry-password')
  })

  it('仓库登录失败时抛出明确错误', async () => {
    state.failLogin = true
    await expect(verifyReleaseImages(application(), ['nginx:v1'])).rejects.toThrow(
      '镜像仓库登录失败'
    )
  })

  it('执行前 digest 变化时拒绝，未变化时放行', async () => {
    const digest = `sha256:${'b'.repeat(64)}`
    state.inspectResults['nginx:v1'] = digest
    await expect(
      assertImageDigestsUnchanged(application(), [{ image: 'nginx:v1', digest }])
    ).resolves.toBeUndefined()

    state.inspectResults['nginx:v1'] = `sha256:${'d'.repeat(64)}`
    await expect(
      assertImageDigestsUnchanged(application(), [{ image: 'nginx:v1', digest }])
    ).rejects.toThrow('发生变化')

    await expect(
      assertImageDigestsUnchanged(application({ verifyImages: false }), [
        { image: 'nginx:v1', digest }
      ])
    ).resolves.toBeUndefined()
  })
})
