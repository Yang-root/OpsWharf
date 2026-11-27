import { app } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Profile 中需要随应用版本同步的文件。 */
const PROFILE_FILES = ['package.json', 'cordis.patch.yml'] as const
const PROFILE_MARKER = '.profile.sha256'

/** ACP bundle 默认模型；变更需同步 spec 与界面文案。 */
export const DSH_MODEL = 'deepseek-v4-flash'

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

async function profileHash(dir: string): Promise<string> {
  const hash = createHash('sha256')
  for (const file of PROFILE_FILES) {
    hash.update(file)
    hash.update(await readFile(join(dir, file)))
  }
  return hash.digest('hex')
}

/**
 * 将随包 profile 同步到 userData。
 * 只覆盖 profile 清单与补丁文件，绝不动 sessions/credentials 等其他内容。
 */
export async function ensureOpsProfile(): Promise<string> {
  const source = bundledProfileDir()
  if (!existsSync(join(source, 'package.json'))) {
    throw new Error(`DSH profile 资源缺失：${source}`)
  }

  const target = opsProfileDir()
  await mkdir(target, { recursive: true })

  const sourceHash = await profileHash(source)
  const markerPath = join(target, PROFILE_MARKER)
  const currentHash = existsSync(markerPath) ? (await readFile(markerPath, 'utf8')).trim() : ''

  if (currentHash !== sourceHash) {
    for (const file of PROFILE_FILES) {
      await writeFile(join(target, file), await readFile(join(source, file)))
    }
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
