import type { InspectionReportItem } from '../../shared/api'
import { METRICS } from '../../shared/insights'
import type { CheckReport, InsightContext, InsightState, InsightsApi, LogInput, LogReport } from '../../shared/insights'
import { connectSshClient, execSshCommand, posixQuote } from '../connectors/ssh.connector'
import { readConnections } from '../models/connection.repository'
import { readInsights, updateInsights } from '../models/insights.repository'
import { readReleaseRecords } from '../models/release.repository'
import { runInspection } from './inspection.service'
import { clusterLogs, MAX_LOG_CHARS, safeText } from './insights-logs'
import {
  addDependency, createDraft, diagnose, evaluateRule, publishedChecklist,
  requiredText, retireDependency, reviewDraft, skipReason, type Target
} from './insights.model'
import { searchKnowledge } from './knowledge.service'
import { assertServiceUnit } from './service.model'
import { resolveSshTarget } from './ssh.service'
import { referenceIssue } from '../../shared/dependency-validity'
import { relationGroups } from '../domain/resource-relations'

const STEP_TIMEOUT = 15000
const RUN_TIMEOUT = 90000
const MAX_STEPS = 24
const iso = () => new Date().toISOString()

async function bounded<T>(run: () => Promise<T>, ms: number): Promise<T> {
  if (ms <= 0) throw new Error('已超时')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('采集超时')), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

// 关联仅补充线索，不把历史记录、文档或拓扑关系当作已确认的现场证据。
async function enrich(
  context: InsightContext, connection: Target, data: InsightState, targets: Target[], deadline: number,
  unit?: string
): Promise<void> {
  const time = () => Math.min(3000, deadline - Date.now())
  const related = data.links.filter((link) => !link.removedAt && link.env === connection.env &&
    [link.source, link.target].some((node) => node.connectionId === connection.id &&
      (!unit || node.kind === 'host' || node.name === unit)))
  const directory = new Map(targets.map(c => [c.id, c]))
  for (const link of related.slice(0, 6)) {
    const nodes = [link.source, link.target].map((node) =>
      targets.find((row) => row.id === node.connectionId && row.env === link.env))
    if (referenceIssue(link, directory, Date.now())) {
      context.gaps.push('有失效或超过 30 天未复核的依赖，已排除。')
      continue
    }
    context.references.push('人工依赖 · ' + nodes[0]?.name + '/' + link.source.name
      + ' → ' + nodes[1]?.name + '/' + link.target.name + ' · ' + link.at)
  }
  if (!related.length) context.gaps.push('未登记可用的资源依赖。')
  if (!context.candidates.length) return
  try {
    const changes = (await bounded(readReleaseRecords, time())).filter((record) =>
      record.connectionId === connection.id && record.env === connection.env &&
      Date.parse(record.startedAt) >= Date.now() - 86400000 && Date.parse(record.startedAt) <= Date.now())
    for (const record of changes.slice(0, 3)) {
      context.references.push('同连接 24 小时内发布 · ' + safeText(record.applicationName)
        + ' · ' + record.status + ' · ' + record.startedAt + ' · ' + record.id)
    }
    if (changes.length) context.gaps.push('发布时间相近不能证明版本变更引发故障。')
  } catch {
    context.gaps.push('未取得发布记录。')
  }
  try {
    const query = unit ?? context.candidates[0].cause
    const knowledge = await bounded(() => searchKnowledge(
      { query, env: connection.env, connectionId: connection.id, limit: 3 },
      { scope: new Set([connection.id]) }
    ), time())
    if (knowledge.sourceStates.some((source) => source.status === 'failed')) {
      context.gaps.push('部分知识来源不可用。')
    }
    if (knowledge.conflicts.length) {
      context.gaps.push('存在冲突资料，暂不采用知识库结论。')
    } else {
      const active = knowledge.hits.filter((hit) =>
        hit.document.status === 'active' && hit.applicability.status === 'match')
      if (!active.length) context.gaps.push('无明确适用的知识条目。')
      for (const hit of active) {
        context.references.push('待核对手册 · ' + safeText(hit.document.title).slice(0, 120)
          + ' · ' + hit.document.version + ' · ' + hit.document.id)
      }
    }
  } catch {
    context.gaps.push('知识库查询失败。')
  }
}

export async function collectLogs(input: LogInput, expectedRevision?:string): Promise<LogReport> {
  if (!input || ![5, 15, 30, 60, 360, 720].includes(input.minutes)) throw new Error('日志窗口无效')
  const unit = requiredText(input.unit)
  if (input.source === 'paste') {
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > MAX_LOG_CHARS) {
      throw new Error('请输入日志，最多 256 Ki 字符')
    }
    const end = input.end ? Date.parse(requiredText(input.end, 48)) : undefined
    if (end !== undefined && (!Number.isFinite(end) || !/(Z|[+-]\d\d:?\d\d)$/.test(input.end!))) {
      throw new Error('请提供带时区的 ISO 截止时间')
    }
    return clusterLogs({ source: '粘贴样本 · 环境未经核实', unit: safeText(unit),
      text: input.text, minutes: input.minutes, journal: false, end })
  }
  if (input.source !== 'journal') throw new Error('不支持的日志来源')
  assertServiceUnit(unit)
  if (unit.startsWith('-')) throw new Error('服务名无效')
  const { connection, target } = await resolveSshTarget(requiredText(input.connectionId),expectedRevision)
  const end = Date.now()
  const since = Math.floor((end - input.minutes * 120_000) / 1000)
  const command = 'journalctl --utc --no-pager -o short-iso-precise -n 2000 --since=@' + since
    + ' --until=@' + Math.ceil(end / 1000) + ' --unit=' + posixQuote(unit)
  const client = await connectSshClient(target)
  try {
    const result = await execSshCommand(client, command, STEP_TIMEOUT)
    if (result.exitCode !== 0 || /permission denied|insufficient permissions|权限不足/i.test(result.stderr)) {
      throw new Error('读取 journal 失败，请检查服务、权限和系统支持')
    }
    const report = clusterLogs({
      source: 'journal · ' + connection.env + ' · ' + connection.name,
      unit, text: result.stdout, journal: true, minutes: input.minutes, end,
      truncated: result.truncated || result.stdout.trimEnd().split('\n').length >= 2000
    })
    if (result.stderr.trim()) report.context.gaps.push('journal 返回警告，可能只有部分记录可见。')
    const [data, targets] = await Promise.all([readInsights(), readConnections()])
    await enrich(report.context, connection, data, targets, Date.now() + 6000, unit)
    return report
  } finally {
    client.end()
  }
}

let running = false

async function executeChecklist(input: { id: string; connectionIds: string[] }): Promise<CheckReport> {
  if (!input || !Array.isArray(input.connectionIds) || input.connectionIds.length < 1 ||
    input.connectionIds.length > 10) throw new Error('请指定 1 至 10 个连接')
  const [data, connections] = await Promise.all([readInsights(), readConnections()])
  const list = publishedChecklist(data, requiredText(input.id))
  const targets = [...new Set(input.connectionIds)].map((id) => {
    const target = connections.find((row) => row.id === id)
    if (!target) throw new Error('连接不存在，请刷新后重试')
    return target
  })
  const deadline = Date.now() + RUN_TIMEOUT
  const report: CheckReport = { at: iso(), checklistId: list.id, targets: [] }
  let steps = 0
  let timeout = false
  for (const target of targets) {
    const last = data.reports.find((row) => row.checklistId === list.id &&
      row.targets.some((node) => node.connectionId === target.id && node.env === target.env))
      ?.targets.find((node) => node.connectionId === target.id)
    const cache = new Map<string, { item: InspectionReportItem; at: string }>()
    const results = []
    const pending = [...list.rules]
    while (pending.length) {
      const rule = pending.shift()!
      const skip = skipReason(list, rule, target)
      const key = METRICS[rule.metric].template
      if (!skip && !cache.has(key)) {
        const at = iso()
        let item: InspectionReportItem
        try {
          if (timeout || steps >= MAX_STEPS) throw new Error('预算耗尽')
          steps++
          const remaining = Math.min(STEP_TIMEOUT, deadline - Date.now())
          const result = await bounded(() => runInspection(
            { templateId: key, connectionIds: [target.id] },
            { [target.id]: target.updatedAt }
          ), remaining)
          item = result.items[0]
          if (!item || item.connectionId !== target.id || item.type !== target.type) throw new Error('连接不匹配')
        } catch (error) {
          const detail = error instanceof Error ? error.message : '采集失败'
          // 超时后底层只读请求可能仍未结束，本轮停止发起后续采集。
          if (/超时/.test(detail)) timeout = true
          item = {
            ok: false, error: timeout || steps > MAX_STEPS ? '超时' : detail,
            connectionId: target.id, type: METRICS[rule.metric].type, durationMs: 0, name: target.name
          }
        }
        cache.set(key, { item, at: item.hostSample?.collectedAt ?? item.containerSample?.collectedAt ?? at })
      }
      const sample = skip ? undefined : cache.get(key)
      const row = evaluateRule(rule, sample?.item, skip,
        last?.results.find((previous) => previous.metric === rule.metric), sample?.at)
      const origin = sample?.item.hostSample ?? sample?.item.containerSample
      if (origin) row.detail += (origin.source === 'ssh-metrics' ? ' · SSH 主机指标' : ' · Docker ps') +
        ' · 连接修订 ' + origin.targetRevision
      results.push(row)
      // 仅在已审核的清单内调整下一步，不自动读取依赖节点或增加工具。
      if (row.status === 'abnormal') {
        const next = pending.findIndex((candidate) => !skipReason(list, candidate, target) &&
          METRICS[candidate.metric].template !== key)
        if (next > 0) pending.unshift(...pending.splice(next, 1))
      }
    }
    const context = diagnose(results)
    if (results.some((row) => row.status !== 'skipped')) {
      await enrich(context, target, data, connections, deadline)
    }
    report.targets.push({ connectionId: target.id, name: target.name, env: target.env, results, context })
  }
  await updateInsights((store) => {
    store.reports.unshift(report)
    store.reports.length = Math.min(store.reports.length, 30)
  })
  return report
}

export const insightsService: InsightsApi = {
  async relations(connectionId) {
    if (connectionId !== undefined && (typeof connectionId !== 'string' || !connectionId.trim())) {
      throw new Error('请选择有效连接')
    }
    const { topologyForConnections } = await import('./incident-topology.service')
    const [connections, data] = await Promise.all([readConnections(), readInsights()])
    const topology = await topologyForConnections(connections)
    return relationGroups(connections, data.links, topology.routes, connectionId)
  },
  state: readInsights,
  async draft(input) {
    const targets = await readConnections()
    return updateInsights((data) => createDraft(data, input, targets))
  },
  async review(input) {
    return updateInsights((data) => reviewDraft(data, input))
  },
  async run(input) {
    if (running) throw new Error('已有清单正在运行，请稍后重试')
    running = true
    try {
      return await executeChecklist(input)
    } finally {
      running = false
    }
  },
  logs: collectLogs,
  async link(input) {
    const targets = await readConnections()
    return updateInsights((data) => addDependency(data, input, targets))
  },
  async unlink(id) {
    await updateInsights((data) => retireDependency(data, requiredText(id)))
  }
}
