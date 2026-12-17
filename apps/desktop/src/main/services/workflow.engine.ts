import { randomUUID } from 'node:crypto'
import type { WorkflowInput, WorkflowRun, WorkflowStep } from '../../shared/api'

export interface WorkflowDeps {
  read: () => Promise<WorkflowRun[]>
  write: (runs: WorkflowRun[]) => Promise<void>
  targets: (input: WorkflowInput) => Promise<WorkflowRun['targets']>
  collect: (run: WorkflowRun, kind: WorkflowStep['kind']) => Promise<{ ok: boolean; summary: string }>
  verifyDeploy: (run: WorkflowRun, id: string, since: string) => Promise<{ summary: string; receipt: NonNullable<WorkflowStep['receipt']> }>
}

const now = () => new Date().toISOString()
const terminal = (r: WorkflowRun) => r.status === 'succeeded' || r.status === 'cancelled'
const current = (r: WorkflowRun) => r.steps.find(s => s.status !== 'succeeded')

export function normalizeWorkflow(input: WorkflowInput): WorkflowInput {
  const validId = (v: unknown) => typeof v === 'string' && !!v && v === v.trim() && v.length <= 128
  if (!input || !['check', 'release'].includes(input.mode) || !validId(input.sshId) ||
      (input.dbId !== undefined && (!validId(input.dbId) || input.dbId === input.sshId))) {
    throw new Error('请选择有效的流程和连接')
  }
  if ((input.mode === 'release' || input.project !== undefined) &&
      (typeof input.project !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(input.project))) {
    throw new Error('项目名应为 1–63 位小写字母、数字、短横线或下划线，以字母或数字开头')
  }
  return { mode: input.mode, sshId: input.sshId, dbId: input.dbId, project: input.project }
}

export function stepKinds(input: WorkflowInput): WorkflowStep['kind'][] {
  const kinds: WorkflowStep['kind'][] = ['host']
  if (input.dbId) kinds.push('database')
  if (input.mode === 'release') kinds.push('deployment')
  if (input.project) kinds.push('containers')
  kinds.push('report')
  return kinds
}

export class WorkflowEngine {
  private queue: Promise<void> = Promise.resolve()
  private initialized = false
  constructor(private deps: WorkflowDeps) {}

  // 仅本地读改写串行，正在等待网络响应的任务可随时停止。
  private serial<T>(fn: (runs: WorkflowRun[]) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const runs = await this.deps.read()
      if (!this.initialized) {
        let changed = false
        for (const run of runs) {
          const step = current(run)
          if (run.status !== 'running' || !step) continue
          run.status = step.status = 'interrupted'
          run.updatedAt = step.finishedAt = now()
          step.summary = '工作台中断，未取得完整结果。请核对后续跑。'
          changed = true
        }
        if (changed) await this.deps.write(runs)
        this.initialized = true
      }
      return fn(runs)
    })
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  list() { return this.serial(async runs => runs) }

  private async save(runs: WorkflowRun[], run: WorkflowRun) {
    run.updatedAt = now()
    let count = 0
    await this.deps.write([run, ...runs.filter(r => r.id !== run.id)]
      .filter(r => !terminal(r) || ++count <= 50))
    return run
  }

  private async checkTargets(run: WorkflowRun) {
    const targets = await this.deps.targets(normalizeWorkflow(run))
    if (targets.length !== run.targets.length || targets.some((t, i) =>
      t.id !== run.targets[i].id || t.type !== run.targets[i].type || t.updatedAt !== run.targets[i].updatedAt)) {
      throw new Error('连接配置已变更，请新建任务')
    }
  }

  start(raw: WorkflowInput, source: WorkflowRun['source']) {
    const input = normalizeWorkflow(raw)
    return this.serial(async runs => {
      const targets = await this.deps.targets(input)
      const run: WorkflowRun = {
        ...input, id: randomUUID(), source, targets, createdAt: now(), updatedAt: now(), status: 'running',
        steps: stepKinds(input).map(kind => ({ kind, status: 'pending', attempts: 0, summary: '' }))
      }
      return this.advance(runs, run)
    })
  }

  private find(runs: WorkflowRun[], id: string) {
    const run = runs.find(r => r.id === id)
    if (!run || terminal(run) || !current(run)) throw new Error('任务不存在或已结束')
    return run
  }

  resume(id: string) {
    return this.serial(async runs => {
      const run = this.find(runs, id)
      if (run.status !== 'failed' && run.status !== 'interrupted') throw new Error('当前任务不可续跑')
      if (current(run)!.attempts >= 3) throw new Error('该步骤已尝试三次，请人工接管')
      await this.checkTargets(run)
      return this.advance(runs, run)
    })
  }

  cancel(id: string) {
    return this.serial(async runs => {
      const run = this.find(runs, id)
      const step = current(run)!
      run.status = step.status = 'cancelled'
      step.finishedAt = now()
      step.summary = [step.summary, '已停止后续步骤，未撤回已发出的请求。'].filter(Boolean).join(' ')
      return this.save(runs, run)
    })
  }

  reconcile(id: string, deployId: string) {
    return this.serial(async runs => {
      const run = this.find(runs, id)
      const step = current(run)!
      if (run.status !== 'waiting' || step.kind !== 'deployment' || !step.startedAt ||
        typeof deployId !== 'string' || !deployId) throw new Error('请选择待核对任务和部署记录')
      await this.checkTargets(run)
      const verified = await this.deps.verifyDeploy(run, deployId, step.startedAt)
      step.summary = verified.summary
      step.receipt = verified.receipt
      step.status = 'succeeded'
      step.deployId = deployId
      step.finishedAt = now()
      return this.advance(runs, run)
    })
  }

  // 同一次原子写入同时归档前序结果并保存下一步执行意图。
  private async advance(runs: WorkflowRun[], run: WorkflowRun): Promise<WorkflowRun> {
    const step = current(run)!
    step.startedAt = now()
    delete step.finishedAt
    if (step.kind === 'deployment') {
      run.status = step.status = 'waiting'
      step.summary = '请在原部署入口完成审批和发布，再关联本次部署记录。'
    } else if (step.kind === 'report') {
      run.status = step.status = 'succeeded'
      step.attempts = 1
      step.finishedAt = now()
      step.summary = '已完成 ' + (run.steps.length - 1) + ' 个步骤，详见各步摘要。'
    } else {
      run.status = step.status = 'running'
      step.attempts++
      step.summary = '正在采集，最长等待 60 秒'
    }
    await this.save(runs, run)
    if (run.status === 'running') {
      void this.execute(run, step).catch(() => {
        // 暂时性写入错误时重新读取最后一次成功保存的步骤，绝不据内存结果继续。
        void this.serial(async saved => {
          const stored = saved.find(r => r.id === run.id)
          if (!stored || stored.status !== 'running') return
          const active = current(stored)
          if (!active || active.kind !== step.kind || active.attempts !== step.attempts) return
          stored.status = active.status = 'interrupted'
          active.summary = '步骤结果未能保存，请核对存储后继续。'
          active.finishedAt = now()
          await this.save(saved, stored)
        }).catch(() => console.error('任务检查点写入失败，请检查本地存储并重启核对'))
      })
    }
    return run
  }

  private async execute(snapshot: WorkflowRun, step: WorkflowStep) {
    let timer: ReturnType<typeof setTimeout> | undefined
    let result: { ok: boolean; summary: string }
    try {
      await this.checkTargets(snapshot)
      const runnable = await this.serial(async runs => {
        const stored = runs.find(r => r.id === snapshot.id)
        if (!stored || stored.status !== 'running') return false
        const active = current(stored)
        return active?.kind === step.kind && active.attempts === step.attempts
      })
      if (!runnable) return
      result = await Promise.race([
        this.deps.collect(snapshot, step.kind),
        new Promise<{ ok: boolean; summary: string }>(resolve => {
          timer = setTimeout(() => resolve({ ok: false, summary: '等待超过 60 秒，结果未知，请核对后再试。' }), 60000)
        })
      ])
    } catch {
      result = { ok: false, summary: '无法采集，请核对连接配置、权限及服务状态。' }
    } finally { clearTimeout(timer) }
    await this.serial(async runs => {
      const run = runs.find(r => r.id === snapshot.id)
      if (!run || run.status !== 'running') return
      const active = current(run)
      if (!active || active.kind !== step.kind || active.attempts !== step.attempts) return
      if (result.ok) {
        try { await this.checkTargets(run) }
        catch { result = { ok: false, summary: '检查期间连接配置已变化或不可用，请重新核对目标。' } }
      }
      active.finishedAt = now()
      active.summary = result.summary
      if (!result.ok) {
        run.status = active.status = 'failed'
        return this.save(runs, run)
      }
      active.status = 'succeeded'
      return this.advance(runs, run)
    })
  }
}
