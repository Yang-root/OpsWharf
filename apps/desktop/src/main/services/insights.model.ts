import { hostIndicators } from '../../shared/host-metrics'
import { containerFacts } from '../domain/container-facts'
import { randomUUID } from 'node:crypto'
import type { ConnectionSummary, InspectionReportItem } from '../../shared/api'
import { METRICS } from '../../shared/insights'
import type {
  Checklist, ChecklistInput, CheckReport, CheckResult, Dependency, DependencyInput, InsightContext,
  InsightRule, InsightState, Metric, Resource, ReviewInput
} from '../../shared/insights'
import { safeText } from './insights-logs'

export type Target = Pick<ConnectionSummary, 'id' | 'name' | 'env' | 'type'> & { updatedAt?: string }

export function requiredText(value: unknown, max = 120): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new Error('请输入 1 至 ' + max + ' 个字符，不能包含控制字符')
  }
  return value.trim()
}

function checkedRules(rules: InsightRule[]): InsightRule[] {
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > 8) throw new Error('请配置 1 至 8 项规则')
  const seen = new Set<Metric>()
  return rules.map((rule) => {
    if (!rule || typeof rule.metric !== 'string' || !Object.hasOwn(METRICS, rule.metric)
      || seen.has(rule.metric)) throw new Error('指标未知或重复')
    seen.add(rule.metric)
    if (!['gte', 'lt'].includes(rule.operator) || !Number.isFinite(rule.threshold)
      || rule.threshold < 0 || rule.threshold > 1e12) throw new Error('无效阈值或比较方式')
    if (!Array.isArray(rule.exceptions) || rule.exceptions.length > 50) throw new Error('每项最多 50 个例外')
    return {
      metric: rule.metric, operator: rule.operator, threshold: rule.threshold,
      exceptions: [...new Set(rule.exceptions.map((id) => requiredText(id)))],
      basis: safeText(requiredText(rule.basis, 180))
    }
  })
}

export function createDraft(data: InsightState, input: ChecklistInput, targets: Target[]): Checklist {
  if (!input || !['test', 'local', 'prod'].includes(input.env)) throw new Error('请选择适用环境')
  const previous = input.previousId ? data.checklists.find((item) => item.id === input.previousId) : null
  if (input.previousId && !previous) throw new Error('待修订清单不存在')
  if (previous && (!previous.review || data.checklists.some((item) => item.previousId === previous.id))) {
    throw new Error('请先审核草稿，并基于最新版本修订')
  }
  if (data.checklists.length >= 500) throw new Error('本地清单已达 500 个版本')
  const name = safeText(requiredText(input.name, 64))
  const rules = checkedRules(input.rules)
  for (const rule of rules) {
    if (rule.exceptions.some((id) => !targets.some((target) =>
      id === target.id && input.env === target.env && target.type === METRICS[rule.metric].type))) {
      throw new Error('例外连接必须匹配环境和指标类型')
    }
  }
  const item: Checklist = {
    id: randomUUID(), series: previous?.series ?? randomUUID(), version: (previous?.version ?? 0) + 1,
    name, env: input.env, rules, previousId: previous?.id, createdAt: new Date().toISOString()
  }
  data.checklists.unshift(item)
  return item
}

export function reviewDraft(data: InsightState, input: ReviewInput): Checklist {
  if (!input || typeof input.approve !== 'boolean') throw new Error('请选择审核结论')
  const item = data.checklists.find((row) => row.id === input.id)
  if (!item || item.review) throw new Error('草稿不存在或已完成审核')
  item.review = {
    id: item.id, reviewer: safeText(requiredText(input.reviewer, 48)), approve: input.approve,
    comment: safeText(requiredText(input.comment, 180)), at: new Date().toISOString()
  }
  return item
}

export function publishedChecklist(data: InsightState, id: string): Checklist {
  const item = data.checklists.find((row) => row.id === id)
  if (!item?.review?.approve || data.checklists.some((row) =>
    row.series === item.series && row.version > item.version && row.review?.approve)) {
    throw new Error('只能运行当前已发布版本')
  }
  return { ...item, rules: checkedRules(item.rules) }
}

export function retireDependency(data: InsightState, id: string): void {
  const item = data.links.find((link) => link.id === id && !link.removedAt)
  if (!item) throw new Error('关系已变更，请刷新后重试')
  item.removedAt = new Date().toISOString()
}

function resourceKey(resource: Resource): string {
  return JSON.stringify([resource.connectionId, resource.kind, resource.name])
}

export function addDependency(data: InsightState, input: DependencyInput, targets: Target[]): Dependency {
  if (data.links.length >= 2000) throw new Error('依赖已达 2000 条，请先管理历史数据')
  function parse(resource: Resource) {
    const target = targets.find((item) => item.id === resource?.connectionId)
    if (!target || !['host', 'service', 'container', 'database'].includes(resource.kind)) {
      throw new Error('请检查资源类型和连接')
    }
    if (target.type !== 'ssh' && resource.kind !== 'database') throw new Error('非 SSH 连接仅能关联数据库资源')
    return {
      target, resource: {
        connectionId: target.id, kind: resource.kind, name: safeText(requiredText(resource.name, 80))
      }
    }
  }
  const from = parse(input?.source)
  const to = parse(input?.target)
  if (from.target.env !== to.target.env) throw new Error('依赖双方需在同一环境')
  if (resourceKey(from.resource) === resourceKey(to.resource)) throw new Error('不能依赖自身')
  if (data.links.some((link) => !link.removedAt && link.id !== input.previousId
    && resourceKey(from.resource) === resourceKey(link.source)
    && resourceKey(to.resource) === resourceKey(link.target))) throw new Error('已存在该依赖')
  const item: Dependency = {
    ...(from.target.updatedAt && to.target.updatedAt
      ? { revisions: [from.target.updatedAt, to.target.updatedAt] as [string,string] } : {}),
    id: randomUUID(), source: from.resource, target: to.resource, env: from.target.env,
    basis: safeText(requiredText(input.basis, 180)), previousId: input.previousId,
    at: new Date().toISOString()
  }
  if (input.previousId) retireDependency(data, input.previousId)
  data.links.unshift(item)
  return item
}

function numeric(input: unknown): number | null {
  if (typeof input !== 'number' && !(typeof input === 'string' && input.trim())) return null
  const n = Number(input)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function fraction(value: unknown, total: unknown, scale = 100): number | null {
  const n = numeric(value)
  const d = numeric(total)
  return n !== null && d ? scale * n / d : null
}

function measure(metric: Metric, item: InspectionReportItem): number | null {
  const metrics = item.metrics && hostIndicators(item.metrics)
  const field = (name: string) =>
    numeric((item.redis ?? item.query)?.rows.find(([key]) => key === name)?.[1])
  if (item.query?.truncated) return null
  switch (metric) {
    case 'disk': return metrics?.diskPercent ?? null
    case 'memory': return metrics?.memoryPercent ?? null
    case 'load': return metrics?.loadPerCpu ?? null
    case 'containers': {
      const all = item.containers
      if (!all?.length) return null
      const samples = all.map(containerFacts)
      const bad = samples.filter(row => row.abnormal).length
      if (!bad && samples.some(row => !row.healthy && !row.completed)) return null
      return bad
    }
    case 'connections': return field('Threads_connected')
    case 'threads': return field('Threads_running')
    case 'longest': {
      const query = item.query
      if (!query) return null
      const i = query.columns.findIndex((col) => col.toLowerCase() === 'time')
      const times = query.rows.map((row) => numeric(row[i]))
      if (i < 0 || times.some((n) => n === null)) return null
      return Math.max(0, ...times.map(Number))
    }
    case 'tables': {
      const i = item.query?.columns.indexOf('user_tables') ?? -1
      return numeric(item.query?.rows[0]?.[i])
    }
    case 'sessions': return item.query?.rows.length ?? null
    case 'redis': return fraction(field('used_memory'), 1024 * 1024, 1)
    case 'fragmentation': return field('mem_fragmentation_ratio')
    case 'replicas': return field('connected_slaves')
  }
}

export function skipReason(list: Checklist, rule: InsightRule, target: Target): string {
  if (target.env !== list.env) return '环境不适用'
  if (target.type !== METRICS[rule.metric].type) return '连接类型不适用'
  if (rule.exceptions.includes(target.id)) return '审核例外'
  return ''
}

export function evaluateRule(
  rule: InsightRule, item: InspectionReportItem | undefined, skip: string,
  previous?: CheckResult, at = new Date().toISOString()
): CheckResult {
  const result: CheckResult = {
    metric: rule.metric, at, value: null, detail: skip, status: 'skipped',
    previous: previous && { value: previous.value, status: previous.status, at: previous.at }
  }
  if (skip) return result
  if (!item?.ok) {
    const detail = item?.error ?? ''
    result.status = 'failed'
    result.detail = /timeout|超时/i.test(detail) ? '采集超时'
      : /denied|permission|权限|拒绝/i.test(detail) ? '权限不足' : '采集失败，检查连接及模板权限'
    return result
  }
  const value = measure(rule.metric, item)
  if (value === null) return { ...result, status: 'unknown', detail: item.hostSample?.missing || item.containerSample?.missing || '缺少完整实测数据' }
  const abnormal = rule.operator === 'gte' ? value >= rule.threshold : value < rule.threshold
  return { ...result, value, status: abnormal ? 'abnormal' : 'normal', detail: METRICS[rule.metric].template }
}

const guidance: Record<Metric, [string, string]> = {
  disk: ['磁盘空间压力', '查看挂载点、日志增长与磁盘剩余空间。'],
  memory: ['内存压力', '核查缓存、进程与容器内存限制。'],
  load: ['主机负载压力', '核对处理器利用率、IO 等待与活跃进程。'],
  containers: ['容器退出或探针异常', '查看重启次数、退出码和服务日志。'],
  connections: ['连接容量压力', '对比连接上限、应用池配置和活跃线程。'],
  threads: ['活跃查询积压', '核查锁等待和长事务。'],
  longest: ['存在耗时会话', '核查慢查询、执行计划和锁等待。'],
  sessions: ['活跃会话积压', '对照数据库连接上限和锁等待。'],
  tables: ['用户表规模偏离基线', '核查表容量与近期迁移记录。'],
  redis: ['Redis 内存压力', '核查内存上限与淘汰计数。'],
  fragmentation: ['Redis 内存碎片', '复核 RSS 与分配器指标。'],
  replicas: ['副本数量异常', '核查复制链路、角色与预期副本数。']
}

export function diagnose(results: CheckReport['targets'][number]['results']): InsightContext {
  const context: InsightContext = {
    facts: [], candidates: [], references: [],
    gaps: ['未采集分布式追踪及源码，无法据此确认完整调用链。']
  }
  const normal = results.filter((row) => row.status === 'normal')
  const abnormal = results.filter((row) => row.status === 'abnormal')
  for (const row of results) {
    const label = METRICS[row.metric].label
    if (row.status === 'unknown' || row.status === 'failed') {
      context.gaps.push(label + ' · ' + row.detail + '，请复核数据源与模板权限。')
    }
    if (row.value === null) continue
    const fact = label + ' = ' + Number(row.value.toFixed(4)) + ' · ' + row.at
    context.facts.push(fact)
    if (row.status !== 'abnormal') continue
    const [hypothesis, next] = guidance[row.metric]
    const others = normal.filter((other) => METRICS[other.metric].template === METRICS[row.metric].template)
    const counter = others.length
      ? '同源 ' + others.map((item) => METRICS[item.metric].label).join('、') + ' 未越界，需要更多样本。'
      : '仅确认阈值命中，需排除短时抖动及不合适的基线。'
    context.candidates.push({
      cause: row.metric !== 'replicas' && row.value === 0 ? label + ' 偏离基线' : hypothesis,
      support: fact, counter, next
    })
  }
  const busy = abnormal.find((item) => item.metric === 'threads')
  const slow = abnormal.find((item) => item.metric === 'longest')
  if (busy && slow) {
    context.candidates.unshift({
      cause: '耗时请求可能与查询积压相关',
      support: '运行线程 ' + busy.value + '、最长活动会话 ' + slow.value + ' 秒均触发规则',
      counter: '两项采集时间接近，尚未确认阻塞关系。',
      next: '按会话检查锁等待和慢查询，先确认影响范围。'
    })
  }
  return context
}
