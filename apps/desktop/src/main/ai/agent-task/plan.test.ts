import { describe, expect, it } from 'vitest'
import { computePlanHash, diffPlans, validatePlan, type PlanToolInfo } from './plan'
import type { AgentTaskScope } from '../../../shared/contracts/ai'

const tools: PlanToolInfo[] = [
  { name: 'ops_list_connections', write: false },
  { name: 'ops_ssh_run_script', write: true }
]

const scope: AgentTaskScope = { targets: [{ id: 'c1', updatedAt: 'v1' }] }

function step(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a',
    title: '核对连接',
    description: '列出已保存连接并核对目标主机',
    expectedOutcome: '返回至少一个已保存连接且包含目标主机',
    risk: 'read',
    toolHints: ['ops_list_connections'],
    ...overrides
  }
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    taskId: 't1',
    version: 1,
    title: '排查连接',
    goal: '查看已保存的连接状态',
    steps: [step()],
    scope,
    id: 'plan-1',
    now: 1000,
    ...overrides
  }
}

describe('Plan 校验与哈希', () => {
  it('接受合法计划并补齐默认字段', () => {
    const plan = validatePlan(
      input({
        assumptions: ['仅本地连接'],
        constraints: ['不执行写操作'],
        steps: [
          step(),
          step({
            id: 'b',
            title: '执行脚本',
            description: '在授权主机运行受控脚本',
            expectedOutcome: '脚本退出码为 0 且输出包含 ok',
            risk: 'write',
            dependsOn: ['a'],
            toolHints: ['ops_ssh_run_script'],
            maxAttempts: 2
          })
        ]
      }),
      tools
    )
    expect(plan.id).toBe('plan-1')
    expect(plan.taskId).toBe('t1')
    expect(plan.version).toBe(1)
    expect(plan.steps).toHaveLength(2)
    expect(plan.steps[0]).toMatchObject({ index: 0, status: 'pending', approvalRequired: false, attempts: 0 })
    expect(plan.steps[1]).toMatchObject({
      index: 1,
      status: 'pending',
      risk: 'write',
      approvalRequired: true,
      maxAttempts: 2,
      dependsOn: ['a']
    })
    expect(plan.planHash).toMatch(/^[a-f0-9]{64}$/)
    expect(plan.createdAt).toBe(1000)
  })

  it('拒绝空步骤、超上限、空字段与笼统预期结果', () => {
    expect(() => validatePlan(input({ steps: [] }), tools)).toThrow(/至少包含 1 个步骤/)
    expect(() =>
      validatePlan(
        input({ steps: Array.from({ length: 13 }, (_, i) => step({ id: `s${i}` })) }),
        tools
      )
    ).toThrow(/不能超过 12 个/)
    expect(() => validatePlan(input({ steps: [step({ title: '  ' })] }), tools)).toThrow(/标题不能为空/)
    expect(() => validatePlan(input({ steps: [step({ description: '' })] }), tools)).toThrow(/说明不能为空/)
    expect(() => validatePlan(input({ steps: [step({ expectedOutcome: '已完成部署' })] }), tools)).toThrow(
      /过于笼统/
    )
    expect(() => validatePlan(input({ title: '' }), tools)).toThrow(/计划标题不能为空/)
  })

  it('拒绝非法依赖、环与未注册工具引用', () => {
    expect(() => validatePlan(input({ steps: [step({ dependsOn: ['missing'] })] }), tools)).toThrow(
      /不存在的步骤/
    )
    expect(() =>
      validatePlan(
        input({
          steps: [
            step({ id: 'a', dependsOn: ['b'] }),
            step({ id: 'b', dependsOn: ['a'] })
          ]
        }),
        tools
      )
    ).toThrow(/依赖存在环/)
    expect(() => validatePlan(input({ steps: [step({ dependsOn: ['a'] })] }), tools)).toThrow(/不能依赖自身/)
    expect(() => validatePlan(input({ steps: [step({ toolHints: ['ops_unknown'] })] }), tools)).toThrow(
      /未注册工具/
    )
    expect(() => validatePlan(input({ steps: [step({ id: 'a' }), step({ id: 'a' })] }), tools)).toThrow(
      /id 重复/
    )
    expect(() =>
      validatePlan(input({ steps: [step({ risk: 'write', approvalRequired: false })] }), tools)
    ).toThrow(/必须要求审批/)
    expect(() => validatePlan(input({ steps: [step({ risk: 'delete' })] }), tools)).toThrow(
      /风险等级只能是/
    )
  })

  it('planHash 覆盖版本、结构与范围，且不随运行期字段变化', () => {
    const base = validatePlan(input(), tools)
    const same = validatePlan(input(), tools)
    expect(same.planHash).toBe(base.planHash)

    const newVersion = validatePlan(input({ version: 2 }), tools)
    expect(newVersion.planHash).not.toBe(base.planHash)

    const newTitle = validatePlan(input({ steps: [step({ title: '核对主机' })] }), tools)
    expect(newTitle.planHash).not.toBe(base.planHash)

    const otherScope: AgentTaskScope = { targets: [{ id: 'c1', updatedAt: 'v2' }] }
    const scoped = validatePlan(input({ scope: otherScope }), tools)
    expect(scoped.planHash).not.toBe(base.planHash)

    const mutated = {
      ...base,
      steps: base.steps.map((item) => ({
        ...item,
        status: 'done' as const,
        attempts: 3,
        evidenceRefs: ['tool:x']
      }))
    }
    expect(computePlanHash(mutated, scope)).toBe(base.planHash)
  })

  it('diffPlans 标识新增、删除与修改步骤', () => {
    const previous = validatePlan(
      input({
        steps: [
          step({ id: 'a' }),
          step({ id: 'b', title: '检查端口', expectedOutcome: '返回监听端口列表' })
        ]
      }),
      tools
    )
    const next = validatePlan(
      input({
        version: 2,
        steps: [
          step({ id: 'a', description: '列出连接并核对主机名' }),
          step({ id: 'c', title: '查看容器', expectedOutcome: '返回容器状态列表' })
        ]
      }),
      tools
    )
    expect(diffPlans(previous, next)).toEqual({ added: ['c'], removed: ['b'], changed: ['a'] })
    expect(diffPlans(null, next)).toEqual({ added: ['a', 'c'], removed: [], changed: [] })
  })
})
