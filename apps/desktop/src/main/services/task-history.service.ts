import type { DeploySummary, FaultEventDetail, ReleaseRecord, RunbookRunSummary, ScheduledRunRecord, WorkflowRun } from '../../shared/api'
import { compareTasks, type Category, type StoredSource, type TaskDetail, type TaskPage, type TaskRef, type TaskRow } from '../../shared/task-history'
import { recordProgress, taskLabels } from '../../shared/task-progress'
import { readWorkflows } from '../models/workflow.repository'
import { readRunbookRuns } from '../models/runbook.repository'
import { readScheduledRuns } from '../models/scheduled-task.repository'
import { listFaultEvents } from '../models/fault.repository'
import { listDeployRecords } from '../models/deploy.repository'
import { readReleaseRecords } from '../models/release.repository'

const limit = 200
const basic = (status: keyof typeof taskLabels): Category => {
  switch (status) {
    case 'needs-review': case 'waiting': return 'attention'
    case 'pending': case 'running': return 'active'
    case 'cancelled': return 'stopped'
    case 'succeeded': return 'finished'
    default: return 'failed'
  }
}

function runRow(run: RunbookRunSummary | WorkflowRun): TaskRow {
  const { processed, total } = recordProgress(run)
  const manual = 'runbookId' in run
  return {
    source: manual ? 'manual' : 'workflow', id: run.id,
    title: manual ? run.runbookName : run.mode === 'release' ? '发布核验 · ' + run.project : '只读检查',
    targets: manual ? [run.connectionName] : run.targets.map(t => t.name),
    at: manual ? run.finishedAt || run.startedAt : run.updatedAt,
    state: taskLabels[run.status], category: basic(run.status), progress: { processed, total }
  }
}

function scheduled(run: ScheduledRunRecord): TaskRow {
  return {
    source: 'scheduled', id: run.id, title: run.taskName || run.templateName || '定时运行', at: run.finishedAt || run.startedAt,
    targets: run.items.map(i => i.name),
    category: run.status === 'success' ? 'finished' : run.status === 'skipped' ? 'stopped' : 'failed',
    state: { success: '成功', skipped: '已跳过', failed: '失败', partial: '部分失败' }[run.status]
  }
}

const faultStates: Record<FaultEventDetail['status'], [Category, string]> = {
  open: ['attention', '待诊断'], diagnosing: ['active', '诊断中'], 'waiting-confirm': ['attention', '待确认'],
  recovering: ['active', '恢复中'], verifying: ['active', '验证中'], recovered: ['finished', '已恢复'],
  failed: ['failed', '未恢复'], interrupted: ['failed', '已中断'], stopped: ['stopped', '已停止']
}
function fault(event: FaultEventDetail): TaskRow {
  const [category, state] = faultStates[event.status]
  return { source: 'fault', id: event.id, title: event.title, env: event.env, targets: [event.connectionName],
    at: event.updatedAt, category, state }
}

function publication(record: DeploySummary | ReleaseRecord): TaskRow {
  const release = 'deployId' in record
  const observation = release ? record.observation?.status : undefined
  const failed = record.healthStatus === 'failed' || observation === 'failed' || observation === 'interrupted'
  const extra = observation ? { running: '观察中', failed: '观察失败', interrupted: '观察中断', passed: '观察通过' }[observation] : ''
  return {
    source: release ? 'release' : 'deploy', id: record.id,
    title: release ? record.applicationName + ' · ' + record.project : record.project,
    env: record.env, targets: [record.connectionName], at: record.finishedAt || record.startedAt || '',
    category: failed ? 'failed' : observation === 'running' ? 'active' : basic(record.status),
    state: [taskLabels[record.status], record.healthStatus === 'failed' ? '健康检查失败' : '', extra].filter(Boolean).join(' · ')
  }
}

// 只读本地仓库，禁止调用带启动恢复、远程刷新或审批副作用的业务入口。
const readers = {
  manual: async () => (await readRunbookRuns()).map(runRow),
  workflow: async () => (await readWorkflows()).map(runRow),
  scheduled: async () => (await readScheduledRuns(true)).map(scheduled),
  fault: async () => (await listFaultEvents({ limit, includeAllActive: true })).map(fault),
  deploy: async () => (await listDeployRecords(limit, true)).map(publication),
  release: async () => (await readReleaseRecords(true)).map(publication)
}

export async function listTasks(): Promise<TaskPage> {
  const names = Object.keys(readers) as StoredSource[]
  const result = await Promise.allSettled(names.map(async name => {
    const rows = await readers[name]()
    if (rows.some(row => !row.id || !row.state || typeof row.title !== 'string' ||
      row.targets.some(n => typeof n !== 'string'))) throw Error('历史记录格式异常')
    return rows.sort(compareTasks)
  }))
  const page: TaskPage = { items: [], unavailable: [], limited: [], at: new Date().toISOString() }
  result.forEach((part, i) => {
    if (part.status === 'rejected') page.unavailable.push(names[i])
    else {
      if (part.value.length >= limit) page.limited.push(names[i])
      page.items.push(...part.value.slice(0, limit))
    }
  })
  page.items.sort(compareTasks)
  return page
}

export async function taskDetail(ref: TaskRef): Promise<TaskDetail | null> {
  if (typeof ref?.id !== 'string' || !ref.id.trim() || ref.id.length > 256 ||
      typeof ref.source !== 'string' || !Object.hasOwn(readers, ref.source)) throw Error('任务引用无效')
  const { source, id } = ref
  if (source === 'scheduled') {
    const run = (await readScheduledRuns(true)).find(r => r.id === id)
    return run ? { row: scheduled(run), lines: [
      '计划 ' + run.taskId + ' · ' + run.templateName,
      '成功 ' + run.successCount + ' · 失败 ' + run.failureCount + ' · 尝试 ' + run.attempts + ' 次',
      ...run.items.map(item => item.name + ' · ' + (item.ok ? '成功' : '失败') + ' · ' + item.durationMs + ' ms'),
      '仅显示运行摘要，不补采原始指标。'
    ] } : null
  }
  if (source === 'release' || source === 'deploy') return publicationDetail(source, id)
  if (source === 'workflow') return workflowDetail(id)
  if (source === 'manual' || source === 'fault') {
    const row = (await readers[source]()).find(r => r.id === id)
    return row ? { row, lines: [] } : null
  }
  return null
}

function verifies(run: WorkflowRun, deploy: DeploySummary) {
  return run.mode === 'release' && run.sshId === deploy.connectionId && run.project === deploy.project &&
    run.steps.some(step => step.kind === 'deployment' && step.status === 'succeeded' &&
      step.deployId === deploy.id && step.receipt?.version === deploy.version)
}

function matches(release: ReleaseRecord, deploy: DeploySummary) {
  return release.deployId === deploy.id && release.connectionId === deploy.connectionId &&
    release.project === deploy.project && release.env === deploy.env && release.deployVersion === deploy.version
}

async function publicationDetail(source: 'release' | 'deploy', id: string): Promise<TaskDetail | null> {
  const [deployments, releases, workflows] = await Promise.allSettled([
    listDeployRecords(limit, true), readReleaseRecords(true), readWorkflows()
  ])
  const lines: string[] = []
  if (deployments.status === 'rejected') {
    if (source === 'deploy') throw Error('部署读取失败')
    lines.push('部署关联读取失败')
  }
  if (releases.status === 'rejected') {
    if (source === 'release') throw Error('发布读取失败')
    lines.push('发布关联读取失败')
  }
  if (workflows.status === 'rejected') lines.push('核验关联读取失败')
  const saved = releases.status === 'fulfilled' ? releases.value : []
  const release = source === 'release' ? saved.find(r => r.id === id) : undefined
  if (source === 'release' && !release) return null
  const candidate = deployments.status === 'fulfilled'
    ? deployments.value.find(d => d.id === (release ? release.deployId : id)) : undefined
  const deploy = candidate && (!release || matches(release, candidate)) ? candidate : undefined
  const record = release ?? deploy
  if (!record) return null
  const row = publication(record)
  const links: TaskRef[] = []
  if (release) {
    lines.push('应用编号 ' + release.applicationId, '镜像版本 ' + release.imageTag)
    if (deploy) links.push({ source: 'deploy', id: deploy.id })
    else lines.push(candidate ? '部署目标或版本不一致，未关联' : '部署记录未找到')
    if (release.rollbackOf) {
      lines.push('回滚来源 ' + release.rollbackOf)
      links.push({ source: 'release', id: release.rollbackOf })
    }
    for (const r of saved.filter(r => r.rollbackOf === id && r.applicationId === release.applicationId)) {
      lines.push('后续回滚 ' + r.id)
      links.push({ source: 'release', id: r.id })
    }
    const observation = release.observation?.status
    lines.push('发布观察 · ' + (observation ? { passed:'通过', failed:'失败', interrupted:'中断', running:'进行中' }[observation] : '未记录'))
  }
  if (deploy) {
    if (!release) {
      for (const r of saved.filter(r => matches(r, deploy))) links.push({ source: 'release', id: r.id })
    }
    lines.push('部署版本 v' + deploy.version)
    if (workflows.status === 'fulfilled') {
      for (const run of workflows.value.filter(r => verifies(r, deploy))) links.push({ source: 'workflow', id: run.id })
    }
    for (const step of deploy.steps) {
      if (step.id !== 'deploy') lines.push(step.label + ' · ' + (step.status === 'skipped' ? '跳过' : taskLabels[step.status]))
    }
  }
  const command = deploy?.steps.find(s => s.id === 'deploy')?.status
  const health = deploy?.healthStatus ?? record.healthStatus
  lines.unshift('部署命令 · ' + (!command ? '未知' : command === 'skipped' ? '跳过' : taskLabels[command]),
    '健康检查 · ' + ({ passed: '通过', failed: '失败', skipped: '未验证' }[health] || '未知'),
    '业务验证 · 未知（未记录独立业务验收）')
  if (!links.some(l => l.source === 'workflow')) lines.push('核验任务 · 未记录')
  row.related = links
  return { row, lines }
}

async function workflowDetail(id: string): Promise<TaskDetail | null> {
  const run = (await readWorkflows()).find(r => r.id === id)
  if (!run) return null
  const row = runRow(run)
  const lines: string[] = []
  if (run.mode !== 'release') return { row, lines }
  const receipt = run.steps.find(s => s.kind === 'deployment')
  if (!receipt?.deployId) return { row, lines: ['关联部署 · 未记录'] }
  try {
    const deploy = (await listDeployRecords(limit, true)).find(d => d.id === receipt.deployId)
    if (!deploy || !verifies(run, deploy)) return { row, lines: ['部署记录缺失或目标、版本不一致'] }
    row.related = [{ source: 'deploy', id: deploy.id }]
    try {
      for (const r of (await readReleaseRecords(true)).filter(r => matches(r, deploy))) {
        row.related.push({ source: 'release', id: r.id })
      }
    } catch { lines.push('发布关联读取失败') }
  } catch { lines.push('部署关联读取失败') }
  return { row, lines }
}
