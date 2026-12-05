import { describe, expect, it } from 'vitest'
import {
  executeCollaboration,
  MAX_COLLABORATION_TASKS,
  normalizeCollaborationTasks,
  type CollaborationTaskInput
} from './collaboration.model'

function task(id: string, overrides: Partial<CollaborationTaskInput> = {}): CollaborativeTask {
  return { id, kind: 'sql_query', connectionId: 'c1', sql: 'select 1', ...overrides }
}

type CollaborativeTask = CollaborationTaskInput

describe('normalizeCollaborationTasks', () => {
  it('接受合法的多类型任务', () => {
    const result = normalizeCollaborationTasks([
      task('q1'),
      task('r1', { kind: 'redis_overview', sql: undefined }),
      task('s1', { kind: 'ssh_metrics', sql: undefined }),
      task('t1', { kind: 'task_history', connectionId: undefined, sql: undefined })
    ])
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.tasks).toHaveLength(4)
      expect(result.tasks[3]).toEqual({ id: 't1', kind: 'task_history', limit: 5 })
    }
  })

  it('拒绝空数组和超过上限', () => {
    expect(normalizeCollaborationTasks([])).toEqual({ ok: false, error: '至少提交 1 个只读任务' })
    const tooMany = Array.from({ length: MAX_COLLABORATION_TASKS + 1 }, (_item, index) =>
      task(`q${index}`)
    )
    expect(normalizeCollaborationTasks(tooMany).ok).toBe(false)
  })

  it('校验 id 格式与唯一性', () => {
    expect(normalizeCollaborationTasks([task('bad id')]).ok).toBe(false)
    const duplicate = normalizeCollaborationTasks([task('q1'), task('q1')])
    expect(duplicate).toEqual({ ok: false, error: '任务 id 重复：q1' })
  })

  it('拒绝未知类型与缺失必填参数', () => {
    expect(normalizeCollaborationTasks([task('x', { kind: 'bash' as never })]).ok).toBe(false)
    expect(normalizeCollaborationTasks([task('q1', { sql: undefined })]).ok).toBe(false)
    expect(
      normalizeCollaborationTasks([task('r1', { kind: 'redis_overview', connectionId: undefined })])
        .ok
    ).toBe(false)
    expect(
      normalizeCollaborationTasks([task('d1', { kind: 'diagnosis', sql: undefined })]).ok
    ).toBe(false)
  })

  it('task_history 的 limit 限制在 1–20', () => {
    const result = normalizeCollaborationTasks([
      task('t1', { kind: 'task_history', sql: undefined, limit: 99 })
    ])
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.tasks[0].limit).toBe(20)
  })

  it('diagnosis 保留可选 SSH 连接', () => {
    const result = normalizeCollaborationTasks([
      task('d1', { kind: 'diagnosis', sql: undefined, playbookId: 'mysql-slow', sshConnectionId: 's1' })
    ])
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.tasks[0].sshConnectionId).toBe('s1')
  })
})

describe('executeCollaboration', () => {
  it('按原顺序返回结果并汇总', async () => {
    const tasks: CollaborationTaskInput[] = [
      task('a'),
      task('b', { kind: 'redis_overview', sql: undefined }),
      task('c', { kind: 'ssh_metrics', sql: undefined })
    ]
    const summary = await executeCollaboration(tasks, async (item) => ({
      summary: `${item.id} 完成`
    }))
    expect(summary.tasks.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(summary.succeeded).toBe(3)
    expect(summary.failed).toBe(0)
  })

  it('并发不超过 2', async () => {
    let active = 0
    let maxActive = 0
    const tasks = Array.from({ length: 4 }, (_item, index) => task(`q${index}`))
    await executeCollaboration(
      tasks,
      async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        active -= 1
        return { summary: 'ok' }
      },
      { concurrency: 2 }
    )
    expect(maxActive).toBe(2)
  })

  it('单任务超时标记失败，其他任务正常返回', async () => {
    const summary = await executeCollaboration(
      [task('slow'), task('fast')],
      async (item) => {
        if (item.id === 'slow') await new Promise((resolve) => setTimeout(resolve, 80))
        return { summary: 'ok' }
      },
      { taskTimeoutMs: 20 }
    )
    expect(summary.tasks[0].ok).toBe(false)
    expect(summary.tasks[0].error).toContain('超时')
    expect(summary.tasks[1].ok).toBe(true)
    expect(summary.failed).toBe(1)
  })

  it('执行异常转为任务失败并脱敏', async () => {
    const summary = await executeCollaboration([task('q1')], async () => {
      throw new Error("password='p@ss'")
    })
    expect(summary.tasks[0].ok).toBe(false)
    expect(summary.tasks[0].error).not.toContain('p@ss')
  })

  it('摘要过长时截断', async () => {
    const summary = await executeCollaboration([task('q1')], async () => ({
      summary: 'x'.repeat(500)
    }))
    expect(summary.tasks[0].summary.length).toBeLessThanOrEqual(201)
  })
})
