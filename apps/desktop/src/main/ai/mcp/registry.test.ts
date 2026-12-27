import { DENIABLE_WRITE_TOOLS } from '../governance.model'
import { describe, expect, it, vi } from 'vitest'
import type { McpToolDefinition } from './server'
import { createOpsTools } from './tools'
import { createToolContext, type OpsToolOptions } from './tools/context'
import {
  aggregateTools,
  createDomainToolLists,
  DOMAIN_FACTORIES,
  EXPECTED_TOOL_ORDER
} from './registry'

vi.mock('electron', () => new Proxy({ app: { getPath: () => process.env.TEMP ?? '.' } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))

function makeTool(name: string): McpToolDefinition {
  return {
    name,
    description: '',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => null
  }
}

function options(): OpsToolOptions {
  return { scope: () => null, audit: vi.fn(), requestApproval: async () => false }
}

describe('工具聚合注册', () => {
  it('检测重复名称并明确报错，不静默覆盖', () => {
    expect(() =>
      aggregateTools([[makeTool('a'), makeTool('b')], [makeTool('a')]], ['a', 'b'])
    ).toThrow('工具名称重复：a')
    expect(() =>
      aggregateTools([[makeTool('a'), makeTool('a')]], ['a'])
    ).toThrow('工具名称重复：a')
  })

  it('检测预期清单缺失的工具', () => {
    expect(() => aggregateTools([[makeTool('a')]], ['a', 'b'])).toThrow('缺少预期工具：b')
  })

  it('检测未预期的额外工具', () => {
    expect(() =>
      aggregateTools([[makeTool('a'), makeTool('extra')]], ['a'])
    ).toThrow('出现未预期工具：extra')
  })

  it('按固定顺序输出聚合结果', () => {
    const tools = aggregateTools([[makeTool('b')], [makeTool('c'), makeTool('a')]], ['a', 'b', 'c'])
    expect(tools.map((tool) => tool.name)).toEqual(['a', 'b', 'c'])
  })

  it('每个领域工厂产出预期数量且名称不重复', () => {
    const context = createToolContext(options())
    const lists = createDomainToolLists(context)
    const counts = Object.fromEntries(
      DOMAIN_FACTORIES.map((factory, index) => [factory.domain, lists[index].length])
    )
    expect(counts).toEqual({
      database: 16,
      ssh: 6,
      maintenance: 13,
      modules: 5,
      loadBalancing: 7,
      llmDeploy: 10,
      serverHealth: 2,
      changePreview: 1,
      hostProfile: 2,
      logDiagnostics: 1,
      docker: 15,
      kubernetes: 9,
      k8sGraph: 9,
      project: 4,
      workflow: 5,
      inspection: 3,
      diagnosis: 2,
      incident: 7,
      fault: 4,
      release: 9,
      knowledge: 1
    })
    for (const list of lists) {
      expect(new Set(list.map((tool) => tool.name)).size).toBe(list.length)
    }
    const names = lists.flat().map((tool) => tool.name)
    expect(names.length).toBe(EXPECTED_TOOL_ORDER.length)
    expect(new Set(names)).toEqual(new Set(EXPECTED_TOOL_ORDER))
  })

  it('对外工具清单保持原顺序且每个工具唯一', () => {
    const tools = createOpsTools(options())
    const names = tools.map((tool) => tool.name)
    expect(names).toEqual([...EXPECTED_TOOL_ORDER])
    expect(new Set(names).size).toBe(names.length)
    expect(names.length).toBe(131)
    expect(tools.filter(t=>t.write).map(t=>t.name).sort()).toEqual([...DENIABLE_WRITE_TOOLS].sort())
  })
})
