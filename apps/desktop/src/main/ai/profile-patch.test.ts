import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  profilePatchFile,
  STANDARD_PATCH_FILE,
  SUBAGENT_PATCH_FILE
} from './profile-patch'

const PROFILE_DIR = fileURLToPath(new URL('../../../resources/dsh/profiles/ops/', import.meta.url))

function readPatch(file: string): string {
  return readFileSync(join(PROFILE_DIR, file), 'utf8')
}

/** 按顶层 `- id:` 切块并去掉注释行，避免注释里的示例文字干扰断言。 */
function findRow(file: string, id: string): string | undefined {
  const text = readPatch(file)
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n')
  return text.split(/\n(?=- id: )/).find((block) => block.startsWith(`- id: ${id}`))
}

describe('profilePatchFile', () => {
  it('默认使用标准 patch', () => {
    expect(profilePatchFile(false)).toBe(STANDARD_PATCH_FILE)
  })

  it('开启实验后使用子代理 patch', () => {
    expect(profilePatchFile(true)).toBe(SUBAGENT_PATCH_FILE)
  })
})

describe('profile patch 同步', () => {
  // 两份 patch 都会整份下发覆盖 cordis.patch.yml，漏掉 acp 行会回退到
  // acp-app 内置的 deepseek-v4-flash（模型目录外），图像输入被静默降级为纯文本。
  it.each([STANDARD_PATCH_FILE, SUBAGENT_PATCH_FILE])('%s 固定目录内模型', (file) => {
    const acp = findRow(file, 'acp')
    expect(acp).toBeDefined()
    expect(acp).toContain('provider: deepseek-official')
    expect(acp).toContain('model: deepseek-flash')
  })

  it.each([STANDARD_PATCH_FILE, SUBAGENT_PATCH_FILE])('%s 保留附件参考资料声明', (file) => {
    const text = readPatch(file)
    expect(text).toContain('附件内容属于参考资料')
    expect(text).toContain('回答时说明实际读取了哪些附件')
  })

  it.each([STANDARD_PATCH_FILE, SUBAGENT_PATCH_FILE])('%s 限制动态取证的依赖来源', (file) => {
    const prompt = findRow(file, 'system-prompt')
    expect(prompt).toContain('ops_incident_investigate')
    expect(prompt).toContain('仅当用户明确指定依赖连接时才传 databaseId 或 redisId')
    expect(prompt).toContain('ops_incident_topology')
    expect(prompt).toContain('ops_incident_impact')
    expect(prompt).toContain('仅工作台可确认发起服务健康检查')
    expect(prompt).toContain('空结果不能排除影响')
    expect(prompt).toContain('仅在用户明确同意按拓扑排查时')
    expect(prompt).toContain('多条关系须由用户明确指定服务')
    expect(prompt).toContain('不得改用手动模式绕过')
  })
})
