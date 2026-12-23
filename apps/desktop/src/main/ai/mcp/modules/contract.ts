import type { ConnectionSummary, Environment, ModulePage, StorageScanInput } from '../../../../shared/api'
import { sshEvidence, sensitiveText } from '../../../services/ssh-evidence'
import { createHash } from 'node:crypto'

export type Fields = Record<string, unknown>
export interface Params extends Fields {
  id:string; name:string; host:string; username:string; database:string; group:string
  connectionId:string; template:string; templateId:string; unit:string; cron:string
  profileId:string; kind:string; filter:string; version:string; action:string; operation:string
  sshId:string; dbId:string; mode:string; project:string; deployId:string
  image:string; applicationId:string; imageTag:string; reason:string; startTime:string; endTime:string
  connectionIds: string[]; roots: string[]; weekdays: number[]
  port: number; days: number; replicas: number; validHours: number
  enabled: boolean; autoRollback: boolean; verifyImages: boolean
  metric:import('../../../../shared/api').AlertMetric; operator:import('../../../../shared/api').AlertOperator
  threshold:number; cooldownMinutes:number; severity:'warning'|'critical'; muteMinutes:number
  alert:boolean; recovery:boolean; inspection:boolean; fault:boolean; diagnosis:boolean; independent:boolean
  title:string; content:string; maintainer:string; condition:string; query:string; dueAt:string; evidenceRef:string
  contextWindow:number; maxTokens:number; minutes:number; indicator:import('../../../../shared/insights').Metric
  providerId:string; modelId:string; containerId:string; containerName:string; intervalSec:number; failureThreshold:number
  type: 'mysql' | 'postgres' | 'ssh' | 'redis'; env: Environment
}
export interface Bound {
  targets: ConnectionSummary[]
  target(id: string): ConnectionSummary
  check(): void
}
export interface Receipt {
  verified: boolean
  result: unknown
  id?: string
  pending?: boolean
  policy?: StorageScanInput
}
export interface Change {
  before: unknown
  after: unknown
  ids?: string[]
  env?: Environment
  commit: () => Promise<Receipt>
}
export interface Capability {
  page: ModulePage
  action: string
  params: string
  description: string
  admin?: boolean
  read?: (p: Params, ctx: Bound) => Promise<unknown>
  prepare?: (p: Params, ctx: Bound) => Promise<Change>
}

export function requireValid(condition: unknown, message = '模块参数、授权或对象状态无效，请刷新后核对'): asserts condition {
  if (!condition) throw new BridgeError(message)
}
export class BridgeError extends Error {}
export const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex')
export const verified = (result: unknown, id?: string): Receipt => ({ verified: true, result, id })
export const visible = (s: string) => /https?:\/\//i.test(s) ? '[地址已隐藏]' : sshEvidence(s, 150).text

// 目录与运行时校验共用参数清单，末尾问号代表可选，避免两份契约漂移。
const integer = new Set(['contextWindow','maxTokens','minutes','cooldownMinutes','muteMinutes','editorFontSize','aiWidth','sidebarWidth','intervalSec','failureThreshold','port','replicas','days','validHours','maxDepth','activeMinutes','growthDays',
  'logRetentionDays','archiveRetentionDays','largeFileMb','largeFileAgeDays'])
const bool = new Set(['alert','recovery','inspection','fault','diagnosis','independent','editorWrap','aiCollapsed','enabled','autoRollback','verifyImages'])
const safe = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 256 && v.trim() === v &&
  !sensitiveText(v) && !sshEvidence(v).suspicious && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v)
export function parameters(op: Capability, value: unknown): Params {
  const fields = op.params.split(' ').filter(Boolean)
  requireValid(value && typeof value === 'object' && !Array.isArray(value))
  const data = value as Fields
  for (const field of fields) if (!field.endsWith('?')) requireValid(Object.hasOwn(data, field), '缺少模块参数 ' + field)
  for (const [key, v] of Object.entries(data)) {
    requireValid(fields.some(field => field.replace(/\?$/, '') === key), '模块参数不在允许列表内，禁止传入凭据')
    if (key === 'warn') requireValid([70,80,90,'off'].includes(v as number|string))
    else if (key === 'content') {
      requireValid(typeof v === 'string' && v.trim() && v.length <= 4000 && !sensitiveText(v) &&
        !sshEvidence(v).suspicious && !/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v))
    } else if (key === 'threshold') requireValid(Number.isFinite(v))
    else if (integer.has(key)) requireValid(Number.isSafeInteger(v))
    else if (bool.has(key)) requireValid(typeof v === 'boolean')
    else if (['roots','connectionIds','weekdays'].includes(key)) {
      requireValid(Array.isArray(v) && v.length >= 1 && v.length <= 10 && new Set(v).size === v.length &&
        v.every(x => key === 'weekdays' ? Number.isInteger(x) && x >= 0 && x <= 6 : safe(x)))
    } else requireValid(safe(v))
  }
  if (data.env) requireValid(['prod','test','local'].includes(String(data.env)))
  requireValid(!Object.values(data).some(v => typeof v === 'string' && /https?:\/\/(?:[^\s]*hook|[^\s]*[?&](?:key|sig)=)/i.test(v)), '禁止传入通知地址或密钥')
  return structuredClone(data) as Params
}

export function describe(op: Capability) {
  return { action: op.action, page: op.page, params: op.params, description: op.description,
    risk: op.prepare ? 'high' : 'read', approvalRequired: !!op.prepare, moduleAdmin: !!op.admin,
    toolName: op.prepare ? 'ops_module_preview → ops_module_apply' : 'ops_module_query' }
}
