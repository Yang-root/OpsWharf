import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTask, AgentTaskPlan } from '../../shared/contracts/agent-task'
import { validatePlan } from '../ai/agent-task/plan'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => paths.userData }
}))

import {
  MAX_AGENT_TASKS,
  MAX_TASK_EVENTS,
  appendAgentTaskEvent,
  assertStepTransition,
  assertTaskTransition,
  closeAgentTaskDb,
  createAgentTask,
  defaultTaskBudget,
  getAgentTask,
  listAgentTaskEvents,
  listAgentTasks,
  replaceAgentPlan,
  saveAgentStep,
  saveAgentTask
} from './agent-task.repository'

function task(id: string, createdAt = 1000): AgentTask {
  return {
    id,
    title: `任务 ${id}`,
    goal: '核对主机状态',
    mode: 'agent',
    driver: 'internal',
    status: 'queued',
    planVersion: 0,
    budget: defaultTaskBudget(),
    modelRef: null,
    role: 'general',
    createdAt
  }
}

function plan(taskId: string, version = 1): AgentTaskPlan {
  return validatePlan(
    {
      taskId,
      version,
      title: '核对主机',
      goal: '核对主机状态',
      steps: [
        {
          id: 'a',
          title: '查看连接',
          description: '列出连接',
          expectedOutcome: '返回至少一个连接',
          risk: 'read'
        }
      ],
      id: `plan-${taskId}-${version}`,
      now: 2000
    },
    []
  )
}

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'ops104-repo-'))
})

afterEach(() => {
  closeAgentTaskDb()
  rmSync(paths.userData, { recursive: true, force: true })
})

describe('agent-task 仓储', () => {
  it('持久化任务、计划版本与步骤，重启后可查询', () => {
    const base = task('t1')
    createAgentTask(base)
    const runtime: AgentTask = { ...base, status: 'planning' }
    saveAgentTask(runtime)
    const first = plan('t1', 1)
    const running: AgentTask = { ...runtime, status: 'running', planVersion: 1, startedAt: 2000 }
    replaceAgentPlan(running, first)

    const loaded = getAgentTask('t1')
    expect(loaded?.task).toMatchObject({ id: 't1', status: 'running', planVersion: 1 })
    expect(loaded?.plan?.planHash).toBe(first.planHash)
    expect(loaded?.plan?.steps).toHaveLength(1)

    const step = loaded!.plan!.steps[0]
    saveAgentStep('t1', 1, { ...step, status: 'in_progress', attempts: 1, startedAt: 2100 })
    const updated = getAgentTask('t1')!
    expect(updated.plan?.steps[0].status).toBe('in_progress')
    // 新版本保留旧版本：v1 步骤仍是 in_progress，v2 为新的 pending
    const second = plan('t1', 2)
    replaceAgentPlan(updated.task, second)
    const after = getAgentTask('t1')!
    expect(after.task.planVersion).toBe(2)
    expect(after.plan?.version).toBe(2)
    expect(after.plan?.steps[0].status).toBe('pending')
  })

  it('拒绝非法状态转移与计划版本不递增', () => {
    createAgentTask(task('t2'))
    expect(() => assertTaskTransition('succeeded', 'running')).toThrow(/非法任务状态转移/)
    expect(() => assertTaskTransition('cancelled', 'running')).toThrow(/非法任务状态转移/)
    expect(() => assertStepTransition('done', 'in_progress')).toThrow(/非法步骤状态转移/)
    expect(() => assertStepTransition('pending', 'done')).toThrow(/非法步骤状态转移/)

    expect(() => saveAgentTask({ ...task('t2'), status: 'succeeded' })).toThrow(/非法任务状态转移/)
    expect(() => replaceAgentPlan({ ...task('t2'), status: 'planning', planVersion: 1 }, plan('t2', 2))).toThrow(
      /计划版本必须递增/
    )
    expect(() => replaceAgentPlan({ ...task('t2'), status: 'planning', planVersion: 1 }, plan('t-miss', 1))).toThrow(
      /计划与任务不匹配/
    )
  })

  it('事件序号递增、afterSeq 补齐且超过上限拒绝追加', () => {
    createAgentTask(task('t3'))
    const first = appendAgentTaskEvent('t3', { type: 'thought_summary', payload: { text: '开始' } })
    const second = appendAgentTaskEvent('t3', { type: 'error', payload: { message: '失败' } })
    expect(first.seq).toBe(1)
    expect(second.seq).toBe(2)
    expect(listAgentTaskEvents('t3')).toHaveLength(2)
    expect(listAgentTaskEvents('t3', 1).map((event) => event.seq)).toEqual([2])
    expect(listAgentTaskEvents('t3', 2)).toEqual([])

    for (let i = 0; i < MAX_TASK_EVENTS - 2; i += 1) {
      appendAgentTaskEvent('t3', { type: 'thought_summary', payload: { text: `n${i}` } })
    }
    expect(() =>
      appendAgentTaskEvent('t3', { type: 'thought_summary', payload: { text: 'overflow' } })
    ).toThrow(/上限/)
    expect(listAgentTaskEvents('t3', 0, MAX_TASK_EVENTS)).toHaveLength(MAX_TASK_EVENTS)
  })

  it('列表按创建时间倒序并裁剪超过上限的最旧任务', () => {
    for (let i = 0; i < MAX_AGENT_TASKS + 2; i += 1) {
      const base = task(`task-${i}`, 1000 + i)
      createAgentTask(base)
      appendAgentTaskEvent(base.id, { type: 'thought_summary', payload: { text: `v${i}` } })
    }
    const records = listAgentTasks(MAX_AGENT_TASKS)
    expect(records).toHaveLength(MAX_AGENT_TASKS)
    expect(records[0].task.id).toBe(`task-${MAX_AGENT_TASKS + 1}`)
    expect(records.map((item) => item.task.id)).not.toContain('task-0')
    expect(getAgentTask('task-0')).toBeNull()
    expect(listAgentTaskEvents('task-0')).toEqual([])
    expect(listAgentTasks(3)).toHaveLength(3)
  })

  it('未知任务追加事件被拒绝', () => {
    expect(() =>
      appendAgentTaskEvent('missing', { type: 'thought_summary', payload: { text: 'x' } })
    ).toThrow(/任务不存在/)
  })
})
