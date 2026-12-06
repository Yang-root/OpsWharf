import { app } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { profilePatchFile } from './profile-patch'

/** Profile 中需要随应用版本同步的文件；patch 按子代理开关选择。 */
const PROFILE_PACKAGE = 'package.json'
const PROFILE_PATCH_TARGET = 'cordis.patch.yml'
const PROFILE_MARKER = '.profile.sha256'

/** Profile patch（- id: acp）里固定的 provider id，需与两份 patch 保持一致。 */
export const DSH_PROVIDER = 'deepseek-official'

/**
 * 实际使用的模型 id，必须存在于 dsh provider 的模型目录中。
 * 目录内：`deepseek-flash`（DeepSeek-V4.1-Flash，text+image）、`deepseek-v4-pro`（text）。
 * 目录外的 id 会被静默降级为纯文本模型，表现为无法读取图片。
 */
export const DSH_MODEL = 'deepseek-flash'

/** DSH 运行目录：所有 profile、会话与凭据都在这里，由应用独占。 */
export function dshHome(): string {
  return join(app.getPath('userData'), 'dsh')
}

/** 运维 profile 的运行时目录。 */
export function opsProfileDir(): string {
  return join(dshHome(), 'profiles', 'ops')
}

/**
 * 定位随应用分发的 profile 源目录。
 * 打包后优先读取 resources；开发态回退到项目 resources 目录。
 */
function bundledProfileDir(): string {
  const resourcesPath = process.resourcesPath
  if (resourcesPath) {
    const packaged = join(resourcesPath, 'dsh', 'profiles', 'ops')
    if (existsSync(join(packaged, 'package.json'))) return packaged
  }
  return join(app.getAppPath(), 'resources', 'dsh', 'profiles', 'ops')
}

async function profileHash(dir: string, subagentEnabled: boolean): Promise<string> {
  const hash = createHash('sha256')
  hash.update(PROFILE_PACKAGE)
  hash.update(await readFile(join(dir, PROFILE_PACKAGE)))
  hash.update(PROFILE_PATCH_TARGET)
  hash.update(await readFile(join(dir, profilePatchFile(subagentEnabled))))
  return hash.digest('hex')
}

/**
 * 将随包 profile 同步到 userData。
 * 只覆盖 profile 清单与补丁文件，绝不动 sessions/credentials 等其他内容。
 * subagentEnabled 为实验开关：切换后目标 patch 与哈希变化，需要重启引擎生效。
 */
export async function ensureOpsProfile(subagentEnabled = false): Promise<string> {
  const source = bundledProfileDir()
  if (!existsSync(join(source, 'package.json'))) {
    throw new Error(`DSH profile 资源缺失：${source}`)
  }

  const target = opsProfileDir()
  await mkdir(target, { recursive: true })

  const sourceHash = await profileHash(source, subagentEnabled)
  const markerPath = join(target, PROFILE_MARKER)
  const currentHash = existsSync(markerPath) ? (await readFile(markerPath, 'utf8')).trim() : ''

  if (currentHash !== sourceHash) {
    await writeFile(join(target, PROFILE_PACKAGE), await readFile(join(source, PROFILE_PACKAGE)))
    await writeFile(
      join(target, PROFILE_PATCH_TARGET),
      await readFile(join(source, profilePatchFile(subagentEnabled)))
    )
    await writeFile(markerPath, sourceHash, 'utf8')
  }

  return target
}

/** 解析 dsh CLI 入口，避免要求用户全局安装 dsh。 */
export function resolveDshBin(): string {
  return require.resolve('@deepseek-ai/dsh/lib/bin.js')
}

/**
 * 解析运行 dsh 的 Node 运行时。
 * DSH 的 loader 只适配特定 Electron 版本，不能直接用 ELECTRON_RUN_AS_NODE，
 * 因此优先使用显式配置或 npm 提供的 Node，最后回退到 PATH 中的 node。
 */
export function resolveNodeBin(): string {
  const override = process.env.DSH_NODE_PATH?.trim()
  if (override) return override
  const npmNode = process.env.npm_node_execpath?.trim()
  if (npmNode) return npmNode
  return 'node'
}

/** 读取 dsh 包版本，用于界面展示与问题定位。 */
export function resolveDshVersion(): string | null {
  try {
    const manifestPath = require.resolve('@deepseek-ai/dsh/package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      version?: unknown
    }
    return typeof manifest.version === 'string' ? manifest.version : null
  } catch {
    return null
  }
}

export interface DshLaunchConfig {
  binPath: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
}

/**
 * 构造 dsh 子进程启动参数。
 * 子进程只拿到模型 Key 与运行目录，业务连接凭据留在主进程。
 */
export function buildLaunchConfig(apiKey: string): DshLaunchConfig {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DSH_HOME: dshHome(),
    DSH_PERMISSION_MODE: 'read-only',
    DSH_TELEMETRY_DISABLED: '1',
    DEEPSEEK_API_KEY: apiKey
  }
  delete env.ELECTRON_RUN_AS_NODE

  return {
    binPath: resolveNodeBin(),
    args: [resolveDshBin(), '--profile', 'ops'],
    cwd: app.getPath('home'),
    env
  }
}
