import { maskSensitive } from '../ai/mask'
import type { LogPattern, LogReport } from '../../shared/insights'

export const MAX_LOG_CHARS = 256 * 1024
const MAX_LINES = 6000
const MAX_PATTERNS = 80
const MAX_SAMPLE = 1200
const STAMP = /^(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:?\d\d))\s+(.+)$/
const INSTANCE = /\b(?:host|pod|instance|node)=([\w.-]{1,80})\b/i
const IS_ERROR = /\b(?:crit(?:ical)?|panic|fatal|error|failed|exception|unhealthy|oom|timeout)\b|exception:|故障|异常|错误|超时|失败/i

export function safeText(value: string): string {
  return maskSensitive(value
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi, '[私钥已隐藏]')
    .replace(/\b(?:authorization|cookie|x-api-key|password|passwd|pwd|secret|token|api[_-]?key|access[_-]?token|client[_-]?secret|refresh[_-]?token)["']?\s*[:=]\s*[^\n]*/gi, '[敏感字段已隐藏]'))
}

function normalize(value: string): string {
  return value.replace(/\b(?:instance|host|pod|node)=[\w.-]+/gi, 'instance=<实例>')
    .replace(/\b((?:trace|request|span|user|order|session|task|job)?[_-]?id)\s*[:=]\s*[\w.-]+/gi, '$1=<ID>')
    .replace(/\b[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\b/gi, '<UUID>')
    .replace(/\b[a-f\d]{12,}\b/gi, '<ID>')
    .replace(/\[\d+\]/g, '[PID]')
    .replace(/\b\d{4,}\b/g, '<数字>')
    .replace(/\s+/g, ' ').trim().slice(0, 240)
}

interface Entry {
  at: number
  sample: string
  instance: string
  message: string
  line: number
}

function parseEntry(raw: string, line: number, journal: boolean, fallback: string): Entry | null {
  let parts = STAMP.exec(raw)
  if (!parts && raw.startsWith('{')) {
    try {
      const item = JSON.parse(raw)
      const time = item.timestamp ?? item['@timestamp'] ?? item.time
      const message = item.message ?? item.msg
      if (typeof time !== 'string' || typeof message !== 'string') return null
      const instance = item.pod ?? item.host ?? item.instance
      const tag = typeof instance === 'string' && /^[\w.-]{1,80}$/.test(instance) ? 'instance=' + instance + ' ' : ''
      const level = typeof item.level === 'string' ? item.level + ' ' : ''
      parts = STAMP.exec(time + ' ' + tag + level + safeText(message.replace(/\r?\n/g, ' ')))
    } catch {
      return null
    }
  }
  if (!parts) return null
  const at = Date.parse(parts[1])
  if (!Number.isFinite(at)) return null
  const host = journal ? /^([\w.-]+)\s+/.exec(parts[2]) : null
  const message = safeText(host ? parts[2].slice(host[0].length) : parts[2])
  return {
    at, line, message,
    sample: safeText(raw).slice(0, MAX_SAMPLE),
    instance: INSTANCE.exec(message)?.[1] ?? host?.[1] ?? fallback
  }
}

export function clusterLogs(input: {
  source: string
  unit: string
  text: string
  journal: boolean
  minutes: number
  end?: number
  truncated?: boolean
}): LogReport {
  const clipped = input.text.slice(0, MAX_LOG_CHARS)
  // 先整段移除私钥，再逐行处理时间戳与多行堆栈，避免截断时泄露密钥正文。
  const lines = clipped.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
    (match) => '[私钥已隐藏]' + '\n'.repeat(match.split('\n').length - 1)).split(/\r?\n/, MAX_LINES + 1)
  let truncated = Boolean(input.truncated) || lines.length > MAX_LINES || input.text.length > MAX_LOG_CHARS
  let skippedLines = 0
  let latest = -Infinity
  const entries: Entry[] = []
  let active: Entry | undefined
  for (const [index, raw] of lines.slice(0, MAX_LINES).entries()) {
    if (!raw.trim()) continue
    const entry = parseEntry(raw, index + 1, input.journal, input.unit)
    if (entry) {
      active = entry
      latest = Math.max(latest, entry.at)
      entries.push(entry)
    } else if (active && /^(?:\s+|Caused by:|Traceback|[a-zA-Z.]+(?:Error|Exception):)/.test(raw)) {
      const sample = active.sample + '\n' + safeText(raw)
      if (sample.length > MAX_SAMPLE) truncated = true
      active.sample = sample.slice(0, MAX_SAMPLE)
    } else {
      active = undefined
      skippedLines++
    }
  }
  const end = input.end ?? (Number.isFinite(latest) ? latest : Date.now())
  const middle = end - input.minutes * 60_000
  const start = middle - input.minutes * 60_000
  const groups = new Map<string, LogPattern>()
  let current = 0
  let previous = 0
  let outside = 0
  for (const entry of entries) {
    if (entry.at <= start || entry.at > end) {
      outside++
      continue
    }
    const pattern = normalize(entry.message)
    const time = new Date(entry.at).toISOString()
    const group = groups.get(pattern) ?? {
      pattern, first: time, last: time, current: 0, previous: 0, error: false,
      instances: [] as string[], sample: entry.sample, line: entry.line
    }
    if (time < group.first) group.first = time
    if (time >= group.last) {
      group.last = time
      group.sample = entry.sample
      group.line = entry.line
    }
    if (entry.at > middle) {
      current++
      group.current++
    } else {
      previous++
      group.previous++
    }
    if (!group.instances.includes(entry.instance)) {
      if (group.instances.length < 20) group.instances.push(entry.instance)
      else truncated = true
    }
    if (IS_ERROR.test(entry.message)) group.error = true
    if (entry.message.length > 240 || entry.sample.length >= MAX_SAMPLE) truncated = true
    groups.set(pattern, group)
  }
  const patterns = [...groups.values()].sort((a, b) => Number(b.error) - Number(a.error)
    || b.current - a.current || b.previous - a.previous).slice(0, MAX_PATTERNS)
  if (groups.size > MAX_PATTERNS) truncated = true
  const gaps = ['仅覆盖本次样本，未接入分布式追踪，不能据此判断故障源。']
  if (truncated) gaps.push('样本、实例或展示模式已截断，比较可能不完整。')
  if (!previous) gaps.push('上一窗口无可识别记录，缺少比较基线。')
  if (!current) gaps.push('当前窗口无可识别记录，不能据此判断服务正常。')
  if (skippedLines) gaps.push(String(skippedLines) + ' 行无法识别，时间戳需包含时区。')
  const errors = patterns.filter((item) => item.error && item.current)
  const facts = errors.slice(0, 4).map((item) =>
    '样本第 ' + item.line + ' 行 · 本期 ' + item.current + ' 次 · ' + item.pattern)
  const candidates = errors.slice(0, 3).map((item) => {
    const database = /pool|connection|too many clients|连接/i.test(item.pattern)
    const memory = /oom|out of memory|heap|内存/i.test(item.pattern)
    return {
      cause: memory ? '内存压力或单进程限制' : database ? '连接容量不足或下游不可达' : '应用或下游服务异常',
      support: '第 ' + item.line + ' 行模式在当前窗口出现 ' + item.current + ' 次',
      counter: '日志只能确认出现错误字样，还需核实请求结果与依赖状态。',
      next: memory ? '对照主机内存、容器限制与重启时间。'
        : database ? '对照同时间段客户端连接池和数据库活动会话。' : '核对首条异常、入口指标及近期发布。'
    }
  })
  return {
    source: input.source, unit: input.unit, at: new Date().toISOString(),
    start: new Date(start).toISOString(), middle: new Date(middle).toISOString(), end: new Date(end).toISOString(),
    current, previous, skippedLines, outside, truncated, patterns,
    context: { facts, candidates, gaps, references: [] }
  }
}
