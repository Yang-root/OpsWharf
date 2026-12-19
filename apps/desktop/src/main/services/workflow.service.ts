import { containerFacts } from '../domain/container-facts'
import { readConnections } from '../models/connection.repository'
import { getDeployRecord } from '../models/deploy.repository'
import { readWorkflows, writeWorkflows } from '../models/workflow.repository'
import { runInspection } from './inspection.service'
import { runDiagnosis } from './diagnosis.service'
import { extractMetricsSignals, evaluateFindings } from './diagnosis.model'
import { WorkflowEngine, type WorkflowDeps } from './workflow.engine'

export const workflowTargets: WorkflowDeps['targets'] = async input => {
  const connections = await readConnections()
  return [input.sshId, ...(input.dbId ? [input.dbId] : [])].map((id, i) => {
    const target = connections.find(c => c.id === id)
    if (!target || !target.updatedAt || (i === 0 ? target.type !== 'ssh' :
        !['mysql', 'postgres'].includes(target.type))) throw new Error('连接不存在或类型不匹配')
    return { id, name: target.name, type: target.type, updatedAt: target.updatedAt }
  })
}

export const verifyDeploy: WorkflowDeps['verifyDeploy'] = async (run, id, since) => {
  const record = await getDeployRecord(id)
  const start = Date.parse(record?.startedAt ?? '')
  const end = Date.parse(record?.finishedAt ?? '')
  if (!record || record.connectionId !== run.sshId || record.project !== run.project ||
      record.status !== 'succeeded' || !['passed', 'skipped'].includes(record.healthStatus) ||
      !(start >= Date.parse(since) && end >= start && end <= Date.now())) {
    throw new Error('需关联等待核对后发起、同主机同项目且已成功完成的部署记录')
  }
  return {
    summary: '已核对部署版本 v' + record.version + '，继续检查当前容器健康。',
    receipt: { version: record.version, approvalId: record.approvalId ?? null, finishedAt: record.finishedAt! }
  }
}

export const collectWorkflow: WorkflowDeps['collect'] = async (run, kind) => {
  if (kind === 'database' && run.dbId) {
    const report = await runDiagnosis({ playbookId: 'db-lock', sqlConnectionId: run.dbId })
    const missing = !report.steps.length || report.steps.some(s => s.status === 'error' || s.status === 'skipped') ||
      !['connectionPercent', 'lockWaitCount', 'longQueryCount'].every(key =>
        report.steps.some(s => Number.isFinite(s.signals?.[key])))
    if (missing) return { ok: false, summary: '数据库检查证据不完整，请核对权限及连接。' }
    const critical = report.findings.some(f => f.severity === 'critical')
    return { ok: !critical, summary: report.conclusion.slice(0, 500) }
  }
  if (kind !== 'host' && kind !== 'containers') throw new Error('未知检查步骤')
  const templateId = kind === 'host' ? 'ssh-host-metrics' : 'ssh-docker-health'
  const report = await runInspection({ templateId, connectionIds: [run.sshId] })
  const item = report.items.find(i => i.connectionId === run.sshId)
  if (!item?.ok) return { ok: false, summary: '采集失败，请检查 SSH 连接和权限。' }
  if (kind === 'host') {
    const signals = item.metrics ? extractMetricsSignals(item.metrics) : {}
    const { loadPerCpu, memoryPercent, diskPercent } = signals
    if (![loadPerCpu, memoryPercent, diskPercent].every(n => Number.isFinite(n) && n >= 0)) {
      return { ok: false, summary: '主机指标不完整，请核对采集权限。' }
    }
    const findings = evaluateFindings([{ id: 'host', title: '主机', kind: 'ssh-metrics',
      connectionId: run.sshId, connectionName: item.name, status: 'ok', durationMs: 0, summary: '', signals }])
    const critical = findings.some(f => f.severity === 'critical')
    return { ok: !critical, summary: '每核负载 ' + Number(loadPerCpu.toFixed(2)) + '，内存 ' + Number(memoryPercent.toFixed(1)) +
      '%，磁盘 ' + Number(diskPercent.toFixed(1)) + '%' + (critical ? '。严重告警，请先处理。' : '') }
  }
  const containers = item.containers?.filter(c => c.project === run.project) ?? []
  if (!containers.length) return { ok: false, summary: '未发现该项目的容器，请核对项目名。' }
  const healthy = containers.filter(c => containerFacts(c).healthy).length
  const ok = healthy === containers.length
  return { ok, summary: '健康容器 ' + healthy + '/' + containers.length +
    (ok ? '，全部通过。' : '，请核对运行状态和健康检查配置。') }
}

export const workflows = new WorkflowEngine({
  read: readWorkflows, write: writeWorkflows, targets: workflowTargets, collect: collectWorkflow, verifyDeploy
})
