import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? paths.userData : paths.userData),
    getAppPath: () => process.cwd(),
    getVersion: () => '0.1.0'
  }
}))

import { buildLaunchConfig, ensureOpsProfile, opsProfileDir } from './profile'

describe('ops profile', () => {
  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'ops-profile-'))
  })

  afterAll(async () => {
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  })

  it('同步 profile 文件并写入哈希标记', async () => {
    const dir = await ensureOpsProfile()
    expect(dir).toBe(opsProfileDir())

    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
    }
    expect(manifest.dsh.profile.bundles).toEqual([
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-acp-app'
    ])

    const patch = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
    expect(patch).toContain('- id: tool-bash')
    expect(patch).toContain('disabled: true')
    expect(patch).toContain('personaPrefix')
  })

  it('默认 patch 禁用子代理', async () => {
    const dir = await ensureOpsProfile()
    const patch = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
    expect(patch).toMatch(/- id: subagent\r?\n  disabled: true/)
    expect(patch).not.toContain('maxActiveSubagents')
  })

  it('开启实验后切换到子代理 patch 并限制并发与深度', async () => {
    const dir = await ensureOpsProfile(false)
    const before = (await readFile(join(dir, '.profile.sha256'), 'utf8')).trim()
    await ensureOpsProfile(true)
    const patch = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
    const after = (await readFile(join(dir, '.profile.sha256'), 'utf8')).trim()

    expect(after).not.toBe(before)
    expect(patch).not.toMatch(/- id: subagent\r?\n  disabled: true/)
    expect(patch).toContain('maxActiveSubagents: 2')
    expect(patch).toContain('maxDepth: 1')
    expect(patch).toContain('toolName: subagent')
  })

  it('关闭实验后恢复标准 patch', async () => {
    const dir = await ensureOpsProfile(false)
    const patch = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
    expect(patch).toMatch(/- id: subagent\r?\n  disabled: true/)
    expect(patch).not.toContain('maxActiveSubagents')
  })

  it('启动参数使用独立 Node，并注入 DSH_HOME 与 Key', () => {
    const launch = buildLaunchConfig('sk-test')
    expect(launch.args[1]).toBe('--profile')
    expect(launch.args[2]).toBe('ops')
    expect(launch.env.DSH_HOME).toBe(join(paths.userData, 'dsh'))
    expect(launch.env.DEEPSEEK_API_KEY).toBe('sk-test')
    expect(launch.env.DSH_TELEMETRY_DISABLED).toBe('1')
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(launch.binPath.length).toBeGreaterThan(0)
  })
})
