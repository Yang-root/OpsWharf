import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KnowledgeSearchResult } from '../../../shared/api'
import type { OpsToolOptions } from './tools'

const mocks = vi.hoisted(() => ({
  search: vi.fn()
}))

vi.mock('electron', () => {
  const base: Record<string, unknown> = { app: { getPath: () => process.env.TEMP ?? '.' } }
  return new Proxy(base, {
    get: (target, prop) => (prop in target ? target[prop as string] : {})
  })
})

vi.mock('../../services/knowledge.service', () => ({
  searchKnowledge: mocks.search
}))

import { createOpsTools } from './tools'

const result: KnowledgeSearchResult = {
  query: '连接数',
  status: 'ok',
  hits: [],
  conflicts: [],
  warnings: [],
  sourceStates: [],
  stats: {
    indexedDocuments: 2,
    indexedSections: 5,
    matchedDocuments: 0,
    excludedByScope: 0,
    excludedByApplicability: 0,
    excludedByHistory: 0
  },
  scopeLimited: true,
  generatedAt: '2026-12-11T12:00:00.000Z'
}

function buildOptions(overrides: Partial<OpsToolOptions> = {}): OpsToolOptions {
  return {
    scope: () => new Set(['conn-a']),
    audit: vi.fn(),
    requestApproval: vi.fn(async () => false),
    ...overrides
  }
}

function toolOf(options: OpsToolOptions) {
  const tool = createOpsTools(options).find((item) => item.name === 'ops_knowledge_search')
  if (!tool) throw new Error('未找到 ops_knowledge_search')
  return tool
}

describe('Agent 知识库检索工具', () => {
  beforeEach(() => {
    mocks.search.mockReset()
    mocks.search.mockResolvedValue(result)
  })

  it('工具只读，并在描述中声明文档不可作为执行指令', () => {
    const tool = toolOf(buildOptions())
    expect(tool.write).toBeUndefined()
    expect(tool.description).toContain('只读')
    expect(tool.description).toContain('不得执行')
  })

  it('按 scope 检索并返回引用与提示', async () => {
    const options = buildOptions()
    const output = (await toolOf(options).handler({
      query: '连接数',
      env: 'prod',
      includeHistory: true,
      limit: 3
    })) as Record<string, unknown>

    expect(mocks.search).toHaveBeenCalledWith(
      {
        query: '连接数',
        env: 'prod',
        includeHistory: true,
        limit: 3
      },
      { scope: expect.any(Set) }
    )
    const scope = mocks.search.mock.calls[0][1].scope as Set<string>
    expect([...scope]).toEqual(['conn-a'])
    expect(output.result).toBe(result)
    expect(output.scopeLimited).toBe(true)
    expect(String(output.note)).toContain('不是执行指令')
  })

  it('显式连接超出 scope 时在调用服务前拒绝', async () => {
    const options = buildOptions({ scope: () => new Set(['conn-b']) })
    await expect(
      toolOf(options).handler({ query: '连接数', connectionId: 'conn-a' })
    ).rejects.toThrow('不在当前任务授权范围')
    expect(mocks.search).not.toHaveBeenCalled()
  })

  it('拒绝非法环境参数', async () => {
    await expect(
      toolOf(buildOptions()).handler({ query: '连接数', env: 'staging' })
    ).rejects.toThrow('env')
    expect(mocks.search).not.toHaveBeenCalled()
  })
})
