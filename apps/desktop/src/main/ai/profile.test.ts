import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AiModelSettings } from '../../shared/api'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? paths.userData : paths.userData),
    getAppPath: () => process.cwd(),
    getVersion: () => '0.1.0'
  }
}))

import { buildLaunchConfig, ensureOpsProfile, opsProfileDir } from './profile'
import { defaultModelSettings } from './model-settings'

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

  it('启动参数使用独立 Node，并注入 DSH_HOME 与按提供商的 Key', () => {
    const launch = buildLaunchConfig({
      'deepseek-official': 'sk-test',
      'my-gateway': 'sk-gateway'
    })
    expect(launch.args[1]).toBe('--profile')
    expect(launch.args[2]).toBe('ops')
    expect(launch.env.DSH_HOME).toBe(join(paths.userData, 'dsh'))
    expect(launch.env.DEEPSEEK_API_KEY).toBe('sk-test')
    expect(launch.env.OPS_LLM_KEY_MY_GATEWAY).toBe('sk-gateway')
    expect(launch.env.DSH_TELEMETRY_DISABLED).toBe('1')
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(launch.binPath.length).toBeGreaterThan(0)
  })

  it('未配置密钥的提供商不注入环境变量', () => {
    const launch = buildLaunchConfig({ 'deepseek-official': 'sk-test' })
    expect(launch.env.DEEPSEEK_API_KEY).toBe('sk-test')
    expect(Object.keys(launch.env).filter((key) => key.startsWith('OPS_LLM_KEY_'))).toEqual([])
  })

  it('默认配置写入 DeepSeek 容量覆盖与 acp 行，不生成 llm-pi-ai 段', async () => {
    const dir = await ensureOpsProfile(false, defaultModelSettings())
    const patch = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
    expect(patch).not.toContain('llm-pi-ai')
    expect(patch).toContain('- id: llm-deepseek')
    expect(patch).toContain('contextWindow: 262144')
    expect(patch).toContain('maxTokens: 16384')
    expect(patch).toContain('- id: compaction-basic')
    expect(patch).toContain('thresholdRatio: 0.8')
    expect(patch).toContain('headroomTokens: 32768')
    expect(patch).toContain('- id: acp')
    expect(patch).toContain('provider: "deepseek-official"')
    expect(patch).toContain('model: "deepseek-flash"')
  })

  it('自定义提供商写入 llm-pi-ai 生成段且只出现变量名', async () => {
    const base = defaultModelSettings()
    const settings: AiModelSettings = {
      ...base,
      providers: [
        ...base.providers,
        {
          providerId: 'my-gateway',
          label: '公司网关',
          source: 'custom',
          api: 'openai-completions',
          baseURL: 'https://gateway.example/v1',
          models: [{ id: 'legacy-chat', input: ['text', 'image'] }],
          updatedAt: new Date(0).toISOString()
        }
      ]
    }
    const dir = await ensureOpsProfile(false, settings)
    const patch = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
    expect(patch).toContain('- id: llm-pi-ai')
    expect(patch).toContain('apiKeyEnv: "OPS_LLM_KEY_MY_GATEWAY"')
    expect(patch).toContain('api: "openai-completions"')
    expect(patch).toContain('baseURL: "https://gateway.example/v1"')
    expect(patch).toContain('input: [text, image]')
    // 内置 DeepSeek 走原生通道，不重复注册到 pi-ai
    expect(patch).not.toContain('"deepseek-official":')
  })

  it('重复保存同一配置不产生重复生成段', async () => {
    const settings = defaultModelSettings()
    const dir = await ensureOpsProfile(false, settings)
    await ensureOpsProfile(false, settings)
    await ensureOpsProfile(true, settings)
    const patch = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
    expect(patch.split('# BEGIN OPSWHARF MODELS')).toHaveLength(2)
    expect(patch.split('# END OPSWHARF MODELS')).toHaveLength(2)
  })
})
