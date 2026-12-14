import { X509Certificate } from 'node:crypto'
import type { Finding, FindingState, MaintenanceLeaseRequest, MaintenanceRequest } from '../../shared/maintenance'

export const DAY = 86_400_000
export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i

export class MaintenanceError extends Error {}
export function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw new MaintenanceError(message)
}

function isMap(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function validateRequest(input: unknown): MaintenanceRequest {
  requireValid(isMap(input), '任务参数无效')
  const { kind } = input
  switch (kind) {
    case 'restore': case 'failover': case 'ca': case 'certificates': case 'capacity': case 'accounts': case 'patches':
      return { kind }
    case 'connectivity': case 'database': {
      const { connectionId, updatedAt } = input
      requireValid(typeof connectionId === 'string' && connectionId.length > 0 && connectionId.length <= 128 &&
        typeof updatedAt === 'string' && Number.isFinite(Date.parse(updatedAt)), '请先选择有效连接')
      return { kind, connectionId, updatedAt }
    }
    case 'provision': {
      const { days } = input
      requireValid(typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 30, '保留期应为 1～30 天')
      return { kind, days }
    }
    case 'drift': {
      const { exceptions } = input
      requireValid(Array.isArray(exceptions) && exceptions.length <= 30 &&
        exceptions.every(key => typeof key === 'string' && /^\/[^\u0000-\u001f]{1,127}$/.test(key)),
      '例外须为以 / 开头的完整字段路径，最多 30 项')
      return { kind, exceptions: [...new Set<string>(exceptions)] }
    }
    default:
      throw new MaintenanceError('未知专项任务')
  }
}

export function validateLease(input: unknown): MaintenanceLeaseRequest {
  requireValid(isMap(input), '隔离库操作无效')
  const { id, revision, action } = input
  requireValid(typeof id === 'string' && UUID.test(id) && typeof revision === 'number' &&
    Number.isSafeInteger(revision) && revision > 0 &&
    (action === 'verify' || action === 'reveal' || action === 'protect' || action === 'unprotect' || action === 'renew' || action === 'reclaim'),
  '隔离库标识、版本或操作无效')
  return { id, revision, action }
}

export function finding(state: FindingState, label: string, detail: string): Finding {
  return { state, label, detail }
}

export function parseDocument(content: string): unknown {
  try {
    return JSON.parse(content.replace(/^\uFEFF/, ''))
  } catch {
    throw new MaintenanceError('文件不是有效的 UTF-8 JSON，请检查格式')
  }
}

function flatten(input: unknown): Map<string, string> {
  requireValid(isMap(input) && Object.keys(input).length > 0, '配置必须是非空 JSON 对象')
  const map = new Map<string, string>()
  function visit(value: unknown, path: string, depth: number): void {
    requireValid(depth <= 16 && path.length <= 128 && map.size < 1000, '配置超出限制，最多 16 层、1000 个字段、128 字符路径')
    if (isMap(value) || Array.isArray(value)) {
      // 保留类型标记，以免数字键对象与数组混淆。路径遵循 JSON Pointer 转义。
      map.set(path, Array.isArray(value) ? 'array' : 'object')
      for (const [key, child] of Object.entries(value)) {
        requireValid(/^[\p{L}\p{N}_.~:/-]{1,80}$/u.test(key), '仅接受常规配置键名')
        visit(child, path + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1'), depth + 1)
      }
    } else {
      requireValid(typeof value !== 'number' || (Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER),
        '配置数值超出可比较范围，请改用字符串')
      map.set(path, JSON.stringify(value))
    }
  }
  visit(input, '', 0)
  return map
}

export function compareConfigs(
  baseline: unknown, instances: { name: string; value: unknown }[], exceptions: string[]
): Finding[] {
  const base = flatten(baseline)
  const results: Finding[] = []
  requireValid(instances.length > 0 && instances.length <= 8, '请选 1～8 个待核查实例')
  for (const instance of instances) {
    const actual = flatten(instance.value)
    const paths = new Set([...base.keys(), ...actual.keys()])
    const changes: string[] = []
    const excluded: string[] = []
    for (const path of paths) {
      if (base.get(path) === actual.get(path)) continue
      const action = !actual.has(path) ? '缺失' : !base.has(path) ? '新增' : '变化'
      const target = exceptions.includes(path) ? excluded : changes
      target.push(`${action} ${path}`)
    }
    const summarize = (items: string[]) =>
      items.slice(0, 24).join('、') + (items.length > 24 ? `（另有 ${items.length - 24} 项未显示）` : '')
    results.push(finding(changes.length ? 'review' : 'pass', instance.name,
      changes.length ? `偏移 ${changes.length} 项 · ${summarize(changes)}` : '未发现例外之外的偏移'))
    if (excluded.length) results.push(finding('info', `${instance.name} · 例外 ${excluded.length} 项`, summarize(excluded)))
  }
  return results
}

export function inspectCertificates(source: string, pem: string, now: number): Finding[] {
  if (/PRIVATE KEY/.test(pem)) return [finding('failed', source, '拒绝含私钥的文件，请只提供公开证书')]
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []
  if (!blocks.length || blocks.length > 16 || blocks.length !== pem.split('-----BEGIN CERTIFICATE-----').length - 1) {
    return [finding('failed', source, '需要完整的 PEM 公共证书链，每份最多 16 张')]
  }
  return blocks.map((block, index) => {
    const label = `${source} · #${index + 1}`
    try {
      const cert = new X509Certificate(block)
      const from = Date.parse(cert.validFrom)
      const until = Date.parse(cert.validTo)
      const days = Math.floor((until - now) / DAY)
      if (!Number.isFinite(from) || !Number.isFinite(until)) throw new Error()
      const state = from > now || until <= now ? 'failed' : days <= 30 ? 'review' : 'pass'
      const status = from > now ? '尚未生效' : until <= now ? '已过期' : `剩余 ${days} 天`
      return finding(state, label, `${status} · 到期 ${new Date(until).toISOString().slice(0, 10)} UTC · ${cert.subject.split('\n').find(s => s.startsWith('CN='))?.slice(0, 90) ?? '未提供 CN'} · 指纹 ${cert.fingerprint256}`)
    } catch {
      return finding('failed', label, '证书无法解析')
    }
  })
}

function dateField(value: unknown): number {
  requireValid(typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value, '日期须为有效的 YYYY-MM-DD')
  return Date.parse(value)
}

function itemName(value: unknown): string {
  requireValid(typeof value === 'string' && /^[\p{L}\p{N}_.@:+/-]{1,80}$/u.test(value), '清单标识限 80 个常规字符，请使用脱敏代号')
  return value
}

function inventory(value: unknown): Record<string, unknown>[] {
  requireValid(Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(isMap),
    '清单须为 1～100 条 JSON 记录，请参考示例')
  return value
}

export function reviewAccounts(value: unknown, now: number): Finding[] {
  return inventory(value).map(row => {
    const name = itemName(row.account)
    requireValid(typeof row.departed === 'boolean' && typeof row.privileged === 'boolean' &&
      typeof row.service === 'boolean' && Array.isArray(row.dependencies) && row.dependencies.length <= 20,
    '账号须声明 departed、privileged、service 布尔字段及 dependencies 数组')
    const dependencies = row.dependencies.map(itemName)
    const risks = []
    const idle = row.lastUsed === null ? null : Math.floor((now - dateField(row.lastUsed)) / DAY)
    requireValid(idle === null || idle >= 0, '最近使用时间不能在未来')
    if (row.departed) risks.push('已离职')
    if (row.expires !== null && dateField(row.expires) <= now) risks.push('已到期')
    if (idle === null) risks.push('缺少使用记录')
    else if (idle >= 90) risks.push(`闲置 ${idle} 天`)
    if (row.privileged) risks.push('高权限，核对最小权限')
    const plan = row.service || dependencies.length
      ? `先确认服务归属与依赖（${dependencies.join('、') || '未列出'}），迁移消费者并验证后再评审`
      : '由负责人核实用途与影响，按审批流程调整权限'
    return finding(risks.length ? 'review' : 'info', name, (risks.join('、') || '未命中已知规则') + ' · ' + plan)
  })
}

function version(value: unknown): string {
  requireValid(typeof value === 'string' && /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(value),
    '仅支持三段数字版本，如 1.2.3')
  return value
}

export function reviewPatches(value: unknown, now: number): Finding[] {
  const rows = inventory(value)
  const order = { test: 0, canary: 1, prod: 2 }
  const results = rows.map(row => {
    const name = itemName(row.instance)
    const software = itemName(row.product)
    const current = version(row.current)
    const fixed = version(row.fixed)
    const published = dateField(row.published)
    requireValid(published <= now, '公告日期不能晚于今天')
    requireValid(row.stage === 'test' || row.stage === 'canary' || row.stage === 'prod', '批次限 test、canary、prod')
    requireValid(Array.isArray(row.affected) && row.affected.length > 0 && row.affected.length <= 100,
      'affected 需列出 1～100 个明确受影响的版本')
    const affected = row.affected.map(version)
    requireValid(!affected.includes(fixed), '修复目标版本仍在受影响清单中')
    requireValid(typeof row.source === 'string' && /^https:\/\/[a-z0-9.-]+\/[a-z0-9._/-]{1,160}$/i.test(row.source),
      '请提供不含查询参数的 HTTPS 公告地址')
    const matches = affected.includes(current)
    const note = matches ? `命中 · 目标 ${fixed} · 回退基线 ${current} · 先验证备份、兼容性与健康，失败停止` :
      '未命中所列版本，不能排除公告未覆盖的影响'
    return { order: order[row.stage], result: finding(matches ? 'review' : 'info',
      `${row.stage} · ${name} · ${software} ${current}`, `${note} · ${row.published} · ${row.source}`) }
  })
  return results.sort((a, b) => a.order - b.order).map(r => r.result)
}

export interface DiskSample { time: number; total: number; free: number }
const gib = (bytes: number): string => (bytes / 2 ** 30).toFixed(2) + ' GiB'

export function capacityAnalysis(current: DiskSample, previous?: DiskSample): Finding[] {
  const { free, total, time } = current
  requireValid(total > 0 && free >= 0 && free <= total && Number.isSafeInteger(total) && Number.isSafeInteger(free),
    '无法确定可用容量')
  const results = [finding(free / total <= 0.15 ? 'review' : 'info', '当前可用空间',
    `${gib(free)} / ${gib(total)} · 可用 ${(free * 100 / total).toFixed(1)}% · 低于或等于 15% 提醒`)]
  if (!previous || time - previous.time < DAY / 24 || previous.total !== total) {
    results.push(finding('unknown', '趋势', '需要同一文件系统上间隔至少 1 小时且总容量一致的历史采样'))
    return results
  }
  const days = (time - previous.time) / DAY
  const growth = (previous.free - free) / days
  const estimate = growth > 0 ? `线性外推约 ${(free / growth).toFixed(1)} 天耗尽` : '本周期未净增长，不外推耗尽时间'
  results.push(finding(growth > 0 && free / growth < 14 ? 'review' : 'info', '两点趋势',
    `自 ${new Date(previous.time).toISOString()} 起，日均净增长 ${gib(growth)} · ${estimate} · 假设速率不变，未计扩容或清理`))
  return results
}
