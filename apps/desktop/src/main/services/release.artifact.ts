import type { Client, ClientChannel } from 'ssh2'
import type { ReleaseApplication, ReleaseArtifactCheck } from '../../shared/api'
import {
  connectSshClient,
  posixQuote,
  type SshScriptResult,
  type SshTarget
} from '../connectors/ssh.connector'
import { getSecret } from '../models/secret.store'
import { resolveSshTarget } from './ssh.service'

const INSPECT_TIMEOUT_MS = 10_000
const LOGIN_TIMEOUT_MS = 30_000
const PULL_TIMEOUT_MS = 300_000
const OUTPUT_LIMIT = 256 * 1024
const IMAGE_REF = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/

export function registrySecretId(applicationId: string): string {
  return `release-registry:${applicationId}`
}

export async function hasRegistrySecret(applicationId: string): Promise<boolean> {
  return Boolean(await getSecret(registrySecretId(applicationId)))
}

function assertImageRef(image: string): string {
  if (!IMAGE_REF.test(image) || image.includes('..')) throw new Error(`镜像引用无效：${image}`)
  return image
}

/** 独立 exec 通道 + stdin：仓库密码不进入命令行。 */
function execWithStdin(
  client: Client,
  command: string,
  stdin: string,
  timeoutMs: number
): Promise<SshScriptResult> {
  return new Promise((resolve, reject) => {
    client.exec(command, (error, stream: ClientChannel) => {
      if (error) {
        reject(error)
        return
      }
      let truncated = false
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let bytes = 0
      const timer = setTimeout(() => {
        try {
          stream.signal('TERM')
        } catch {
          // 服务端可能不支持 signal 请求
        }
        stream.close()
      }, timeoutMs)

      const collect = (target: Buffer[]) => (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > OUTPUT_LIMIT) {
          truncated = true
          return
        }
        target.push(chunk)
      }
      stream.on('data', collect(stdout))
      stream.stderr.on('data', collect(stderr))
      stream.on('close', (code: number | null) => {
        clearTimeout(timer)
        resolve({
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          truncated,
          timedOut: false,
          cancelled: false,
          exitCode: code,
          signal: null
        })
      })
      stream.on('error', (streamError: Error) => {
        clearTimeout(timer)
        reject(streamError)
      })
      stream.end(stdin.endsWith('\n') ? stdin : `${stdin}\n`)
    })
  })
}

async function inspectImage(client: Client, image: string): Promise<string | null> {
  const result = await runCommand(
    client,
    `docker image inspect --format '{{.Id}}' ${posixQuote(assertImageRef(image))} 2>&1`,
    INSPECT_TIMEOUT_MS
  )
  if (result.exitCode !== 0) return null
  const digest = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /^sha256:[a-f0-9]{64}$/i.test(line))
  return digest ?? null
}

function runCommand(client: Client, command: string, timeoutMs: number): Promise<SshScriptResult> {
  return new Promise((resolve, reject) => {
    client.exec(command, (error, stream: ClientChannel) => {
      if (error) {
        reject(error)
        return
      }
      let truncated = false
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let bytes = 0
      const timer = setTimeout(() => {
        try {
          stream.signal('TERM')
        } catch {
          // 服务端可能不支持 signal 请求
        }
        stream.close()
      }, timeoutMs)
      const collect = (target: Buffer[]) => (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > OUTPUT_LIMIT) {
          truncated = true
          return
        }
        target.push(chunk)
      }
      stream.on('data', collect(stdout))
      stream.stderr.on('data', collect(stderr))
      stream.on('close', (code: number | null) => {
        clearTimeout(timer)
        resolve({
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          truncated,
          timedOut: false,
          cancelled: false,
          exitCode: code,
          signal: null
        })
      })
      stream.on('error', (streamError: Error) => {
        clearTimeout(timer)
        reject(streamError)
      })
    })
  })
}

function outputText(result: SshScriptResult): string {
  return `${result.stdout}\n${result.stderr}`.trim().slice(0, 500)
}

async function connectTarget(application: ReleaseApplication,revision?:string): Promise<{
  client: Client
  target: SshTarget
}> {
  const { target } = await resolveSshTarget(application.connectionId,revision)
  const client = await connectSshClient(target)
  return { client, target }
}

async function loginRegistry(
  client: Client,
  application: ReleaseApplication
): Promise<void> {
  const registry = application.registry
  if (!registry?.url) throw new Error('未配置镜像仓库地址，无法拉取镜像')
  const secret = await getSecret(registrySecretId(application.id))
  if (!secret) throw new Error('未保存镜像仓库密码，无法拉取镜像')
  const username = registry.username
  const command = `docker login ${posixQuote(registry.url)} --username ${posixQuote(
    username
  )} --password-stdin 2>&1`
  const result = await execWithStdin(client, command, secret, LOGIN_TIMEOUT_MS)
  if (result.exitCode !== 0) {
    throw new Error(`镜像仓库登录失败：${outputText(result) || 'docker login 返回非零'}：${result.stdout.includes('unauthorized') ? '账号或密码错误' : '请检查仓库地址与凭据'}`)
  }
}

async function pullImage(client: Client, image: string): Promise<void> {
  const result = await runCommand(
    client,
    `docker pull ${posixQuote(assertImageRef(image))} 2>&1`,
    PULL_TIMEOUT_MS
  )
  if (result.exitCode !== 0) {
    throw new Error(`拉取镜像 ${image} 失败：${outputText(result) || 'docker pull 返回非零'}`)
  }
}

/**
 * 预检制品：检查镜像是否存在；配置了 registry.pull 时先登录并拉取。
 * 未开启 verifyImages 的应用返回 skipped，保持旧行为。
 */
export async function verifyReleaseImages(
  application: ReleaseApplication,
  images: string[],
  binding?: { revision:string; check:()=>void }
): Promise<ReleaseArtifactCheck[]> {
  if (!application.verifyImages) {
    return images.map((image) => ({
      image,
      digest: null,
      status: 'skipped' as const,
      detail: '未开启制品校验'
    }))
  }
  if (images.length === 0) return []

  let client: Client | null = null
  try {
    const connected = await connectTarget(application,binding?.revision)
    client = connected.client
    let loggedIn = false
    const checks: ReleaseArtifactCheck[] = []
    for (const image of images) {
      const found = await inspectImage(client, image)
      if (found) {
        checks.push({ image, digest: found, status: 'found', detail: '镜像已存在' })
        continue
      }
      if (!application.registry?.pull) {
        checks.push({
          image,
          digest: null,
          status: 'missing',
          detail: '目标机不存在该镜像，且未开启仓库拉取'
        })
        continue
      }
      if (!loggedIn) {
        binding?.check()
        await loginRegistry(client, application)
        loggedIn = true
      }
      binding?.check()
      await pullImage(client, image)
      const digest = await inspectImage(client, image)
      checks.push(
        digest
          ? { image, digest, status: 'pulled', detail: '已从仓库拉取' }
          : { image, digest: null, status: 'missing', detail: '拉取后仍无法读取镜像 digest' }
      )
    }
    return checks
  } finally {
    client?.end()
  }
}

/** 执行前校验 digest 未被替换；不执行任何拉取。 */
export async function assertImageDigestsUnchanged(
  application: ReleaseApplication,
  expected: { image: string; digest: string }[],
  revision?:string
): Promise<void> {
  if (!application.verifyImages || expected.length === 0) return
  let client: Client | null = null
  try {
    const connected = await connectTarget(application,revision)
    client = connected.client
    for (const item of expected) {
      if (!item.digest) continue
      const current = await inspectImage(client, item.image)
      if (!current) throw new Error(`镜像 ${item.image} 在发布前已不存在`)
      if (current !== item.digest) {
        throw new Error(
          `镜像 ${item.image} 在预检后发生变化（${item.digest} → ${current}），请重新预检`
        )
      }
    }
  } finally {
    client?.end()
  }
}
