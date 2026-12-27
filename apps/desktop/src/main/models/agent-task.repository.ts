import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  AgentPlanStep,
  AgentStepStatus,
  AgentTask,
  AgentTaskBudget,
  AgentTaskEvent,
  AgentTaskEventDraft,
  AgentTaskPlan,
  AgentTaskStatus
} from '../../shared/contracts/agent-task'

/** 本地保留上限：最多保留最近 200 个任务，超出时裁剪最旧任务及其计划/步骤/事件。 */
export const MAX_AGENT_TASKS = 200
/** 单任务事件上限；达到上限后拒绝继续追加，避免单个任务撑爆本地存储。 */
export const MAX_TASK_EVENTS = 1000

export class AgentTaskError extends Error {}

export function defaultTaskBudget(): AgentTaskBudget {
  return {
    maxSteps: 12,
    maxModelCalls: 24,
    maxToolCalls: 30,
    maxReplans: 2,
    stepTimeoutMs: 120_000,
    taskTimeoutMs: 15 * 60_000,
    usedModelCalls: 0,
    usedToolCalls: 0,
    usedReplans: 0
  }
}

const TASK_TRANSITIONS: Record<AgentTaskStatus, AgentTaskStatus[]> = {
  queued: ['planning', 'running', 'failed', 'cancelled', 'manual_takeover'],
  planning: ['running', 'failed', 'cancelled', 'manual_takeover'],
  running: ['awaiting_approval', 'paused', 'succeeded', 'failed', 'cancelled', 'manual_takeover'],
  awaiting_approval: ['running', 'paused', 'succeeded', 'failed', 'cancelled', 'manual_takeover'],
  paused: ['running', 'failed', 'cancelled', 'manual_takeover'],
  failed: ['running', 'cancelled', 'manual_takeover'],
  succeeded: [],
  cancelled: [],
  manual_takeover: []
}

const STEP_TRANSITIONS: Record<AgentStepStatus, AgentStepStatus[]> = {
  pending: ['in_progress', 'skipped', 'cancelled', 'blocked'],
  in_progress: ['pending', 'awaiting_approval', 'done', 'failed', 'blocked', 'cancelled'],
  awaiting_approval: ['in_progress', 'pending', 'failed', 'blocked', 'cancelled'],
  blocked: ['pending', 'in_progress', 'failed', 'skipped', 'cancelled'],
  failed: ['pending', 'in_progress', 'cancelled'],
  done: [],
  skipped: [],
  cancelled: []
}

export function assertTaskTransition(from: AgentTaskStatus, to: AgentTaskStatus): void {
  if (from === to) return
  if (!TASK_TRANSITIONS[from]?.includes(to)) {
    throw new AgentTaskError(`非法任务状态转移：${from} → ${to}`)
  }
}

export function assertStepTransition(from: AgentStepStatus, to: AgentStepStatus): void {
  if (from === to) return
  if (!STEP_TRANSITIONS[from]?.includes(to)) {
    throw new AgentTaskError(`非法步骤状态转移：${from} → ${to}`)
  }
}

export interface AgentTaskRecord {
  task: AgentTask
  plan: AgentTaskPlan | null
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_tasks(
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_learning(
  task_id TEXT PRIMARY KEY,
  data TEXT,
  changed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_plan_versions(
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  UNIQUE(task_id, version)
);
CREATE TABLE IF NOT EXISTS agent_plan_steps(
  task_id TEXT NOT NULL,
  plan_version INTEGER NOT NULL,
  step_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  status TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (task_id, plan_version, step_id)
);
CREATE TABLE IF NOT EXISTS agent_task_events(
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data TEXT NOT NULL,
  UNIQUE(task_id, seq)
);
CREATE INDEX IF NOT EXISTS agent_task_events_seq ON agent_task_events(task_id, seq);
`

export function agentTaskDbPath(): string {
  return join(app.getPath('userData'), 'agent-tasks-v1.sqlite')
}

const connections = new Map<string, DatabaseSync>()

/** 按路径复用连接，避免每次事件追加都重新打开 SQLite 文件。 */
function openDb(path: string): DatabaseSync {
  const existing = connections.get(path)
  if (existing) return existing
  const db = new DatabaseSync(path)
  // WAL + NORMAL 降低本地事件逐条提交的刷盘开销，同时保持进程崩溃可恢复
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=2000;')
  db.exec(SCHEMA)
  connections.set(path, db)
  return db
}

/** 关闭缓存连接；测试清理临时目录前调用。 */
export function closeAgentTaskDb(path = agentTaskDbPath()): void {
  const db = connections.get(path)
  if (!db) return
  try {
    db.close()
  } catch {
    // 连接已关闭时忽略
  }
  connections.delete(path)
}

/** 每个操作一次短事务（BEGIN IMMEDIATE），同进程同步调用天然串行。 */
function withDb<T>(fn: (db: DatabaseSync) => T): T {
  const db = openDb(agentTaskDbPath())
  try {
    db.exec('BEGIN IMMEDIATE')
    const result = fn(db)
    db.exec('COMMIT')
    return result
  } catch (cause) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // 回滚失败时保留原始错误
    }
    throw cause
  }
}

export { withDb as withAgentTaskDb }

function parseJson<T>(raw: unknown): T | null {
  if (typeof raw !== 'string') return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function validTask(value: AgentTask | null): value is AgentTask {
  return Boolean(
    value &&
      typeof value.id === 'string' &&
      typeof value.title === 'string' &&
      typeof value.goal === 'string' &&
      typeof value.status === 'string' &&
      Number.isInteger(value.planVersion)
  )
}

function readTaskRow(db: DatabaseSync, taskId: string): AgentTask | null {
  const row = db.prepare('SELECT data FROM agent_tasks WHERE id=?').get(taskId) as
    | { data?: unknown }
    | undefined
  const parsed = row ? parseJson<AgentTask>(row.data) : null
  return validTask(parsed) ? parsed : null
}

function readPlan(db: DatabaseSync, task: AgentTask): AgentTaskPlan | null {
  if (task.planVersion <= 0) return null
  const headerRow = db
    .prepare('SELECT data FROM agent_plan_versions WHERE task_id=? AND version=?')
    .get(task.id, task.planVersion) as { data?: unknown } | undefined
  const header = headerRow ? parseJson<AgentTaskPlan>(headerRow.data) : null
  if (!header) return null
  const stepRows = db
    .prepare(
      'SELECT data FROM agent_plan_steps WHERE task_id=? AND plan_version=? ORDER BY idx ASC'
    )
    .all(task.id, task.planVersion) as Array<{ data?: unknown }>
  const steps: AgentPlanStep[] = []
  for (const row of stepRows) {
    const step = parseJson<AgentPlanStep>(row.data)
    if (step) steps.push(step)
  }
  return { ...header, steps }
}

function readRecord(db: DatabaseSync, task: AgentTask): AgentTaskRecord {
  return { task, plan: readPlan(db, task) }
}

function pruneTasks(db: DatabaseSync): void {
  const kept = db.prepare('SELECT id FROM agent_tasks ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(MAX_AGENT_TASKS) as Array<{ id?: unknown }>
  const keep = new Set(kept.map((row) => String(row.id)))
  const all = db.prepare('SELECT id FROM agent_tasks').all() as Array<{ id?: unknown }>
  for (const row of all) {
    const id = String(row.id)
    if (keep.has(id)) continue
    db.prepare('DELETE FROM agent_learning WHERE task_id=?').run(id)
    db.prepare('DELETE FROM agent_task_events WHERE task_id=?').run(id)
    db.prepare('DELETE FROM agent_plan_steps WHERE task_id=?').run(id)
    db.prepare('DELETE FROM agent_plan_versions WHERE task_id=?').run(id)
    db.prepare('DELETE FROM agent_tasks WHERE id=?').run(id)
  }
}

export function createAgentTask(task: AgentTask): AgentTaskRecord {
  return withDb((db) => {
    if (readTaskRow(db, task.id)) throw new AgentTaskError(`任务已存在：${task.id}`)
    db.prepare('INSERT INTO agent_tasks(id,data,created_at) VALUES(?,?,?)').run(
      task.id,
      JSON.stringify(task),
      task.createdAt
    )
    pruneTasks(db)
    return { task, plan: null }
  })
}

export function getAgentTask(taskId: string): AgentTaskRecord | null {
  return withDb((db) => {
    const task = readTaskRow(db, taskId)
    return task ? readRecord(db, task) : null
  })
}

export function listAgentTasks(limit: number): AgentTaskRecord[] {
  return withDb((db) => {
    const safe = Math.max(1, Math.min(MAX_AGENT_TASKS, Math.trunc(limit)))
    const rows = db
      .prepare('SELECT data FROM agent_tasks ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(safe) as Array<{ data?: unknown }>
    const records: AgentTaskRecord[] = []
    for (const row of rows) {
      const task = parseJson<AgentTask>(row.data)
      if (validTask(task)) records.push(readRecord(db, task))
    }
    return records
  })
}

export function saveAgentTask(task: AgentTask): AgentTaskRecord {
  return withDb((db) => {
    const previous = readTaskRow(db, task.id)
    if (!previous) throw new AgentTaskError('任务不存在或已删除')
    assertTaskTransition(previous.status, task.status)
    if (previous.status === 'failed' && task.status === 'running') {
      db.prepare('DELETE FROM agent_learning WHERE task_id=? AND data IS NOT NULL').run(task.id)
    }
    db.prepare('UPDATE agent_tasks SET data=? WHERE id=?').run(JSON.stringify(task), task.id)
    return readRecord(db, task)
  })
}

export function replaceAgentPlan(task: AgentTask, plan: AgentTaskPlan): AgentTaskRecord {
  return withDb((db) => {
    const previous = readTaskRow(db, task.id)
    if (!previous) throw new AgentTaskError('任务不存在或已删除')
    if (plan.taskId !== task.id) throw new AgentTaskError('计划与任务不匹配')
    assertTaskTransition(previous.status, task.status)
    const maxRow = db
      .prepare('SELECT COALESCE(MAX(version),0) AS v FROM agent_plan_versions WHERE task_id=?')
      .get(task.id) as { v?: unknown } | undefined
    const nextVersion = Number(maxRow?.v ?? 0) + 1
    if (!Number.isInteger(plan.version) || plan.version !== nextVersion) {
      throw new AgentTaskError('计划版本必须递增')
    }
    db.prepare('INSERT INTO agent_plan_versions(id,task_id,version,data) VALUES(?,?,?,?)').run(
      plan.id,
      task.id,
      plan.version,
      JSON.stringify(plan)
    )
    db.prepare('DELETE FROM agent_plan_steps WHERE task_id=? AND plan_version=?').run(
      task.id,
      plan.version
    )
    const insertStep = db.prepare(
      'INSERT INTO agent_plan_steps(task_id,plan_version,step_id,idx,status,data) VALUES(?,?,?,?,?,?)'
    )
    for (const step of plan.steps) {
      insertStep.run(task.id, plan.version, step.id, step.index, step.status, JSON.stringify(step))
    }
    const updated: AgentTask = { ...task, planVersion: plan.version }
    db.prepare('UPDATE agent_tasks SET data=? WHERE id=?').run(JSON.stringify(updated), task.id)
    return readRecord(db, updated)
  })
}

export function saveAgentStep(
  taskId: string,
  planVersion: number,
  step: AgentPlanStep
): AgentTaskRecord {
  return withDb((db) => {
    const task = readTaskRow(db, taskId)
    if (!task) throw new AgentTaskError('任务不存在或已删除')
    if (task.planVersion !== planVersion) throw new AgentTaskError('步骤不属于当前计划版本')
    const row = db
      .prepare(
        'SELECT data FROM agent_plan_steps WHERE task_id=? AND plan_version=? AND step_id=?'
      )
      .get(taskId, planVersion, step.id) as { data?: unknown } | undefined
    const previous = row ? parseJson<AgentPlanStep>(row.data) : null
    if (!previous) throw new AgentTaskError(`步骤不存在：${step.id}`)
    assertStepTransition(previous.status, step.status)
    db.prepare(
      'UPDATE agent_plan_steps SET idx=?, status=?, data=? WHERE task_id=? AND plan_version=? AND step_id=?'
    ).run(step.index, step.status, JSON.stringify(step), taskId, planVersion, step.id)
    return readRecord(db, task)
  })
}

function validDraft(value: AgentTaskEventDraft | null): value is AgentTaskEventDraft {
  return Boolean(
    value &&
      typeof value.type === 'string' &&
      value.payload &&
      typeof value.payload === 'object' &&
      !Array.isArray(value.payload)
  )
}

export function appendAgentTaskEvent(taskId: string, draft: AgentTaskEventDraft): AgentTaskEvent {
  return withDb((db) => {
    const task = readTaskRow(db, taskId)
    if (!task) throw new AgentTaskError('任务不存在或已删除')
    const countRow = db
      .prepare('SELECT COUNT(*) AS n FROM agent_task_events WHERE task_id=?')
      .get(taskId) as { n?: unknown } | undefined
    if (Number(countRow?.n ?? 0) >= MAX_TASK_EVENTS) {
      throw new AgentTaskError(`任务事件数量已达上限（${MAX_TASK_EVENTS} 条），本次事件未写入`)
    }
    const seqRow = db
      .prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM agent_task_events WHERE task_id=?')
      .get(taskId) as { seq?: unknown } | undefined
    const event = {
      ...draft,
      id: randomUUID(),
      taskId,
      seq: Number(seqRow?.seq ?? 0) + 1,
      createdAt: Date.now()
    } as AgentTaskEvent
    db.prepare('INSERT INTO agent_task_events(id,task_id,seq,data) VALUES(?,?,?,?)').run(
      event.id,
      taskId,
      event.seq,
      JSON.stringify(event)
    )
    return event
  })
}

export function listAgentTaskEvents(
  taskId: string,
  afterSeq = 0,
  limit = 200
): AgentTaskEvent[] {
  return withDb((db) => {
    const safeAfter = Number.isFinite(afterSeq) ? Math.max(0, Math.trunc(afterSeq)) : 0
    const safeLimit = Math.max(1, Math.min(MAX_TASK_EVENTS, Math.trunc(limit)))
    const rows = db
      .prepare(
        'SELECT data FROM agent_task_events WHERE task_id=? AND seq>? ORDER BY seq ASC LIMIT ?'
      )
      .all(taskId, safeAfter, safeLimit) as Array<{ data?: unknown }>
    const events: AgentTaskEvent[] = []
    for (const row of rows) {
      const event = parseJson<AgentTaskEvent>(row.data)
      if (event && typeof event.seq === 'number') events.push(event)
    }
    return events
  })
}

/** 防止损坏的草稿写入；供服务入参校验后、仓储写入前复用。 */
export function isValidEventDraft(value: unknown): value is AgentTaskEventDraft {
  return validDraft(value as AgentTaskEventDraft | null)
}
