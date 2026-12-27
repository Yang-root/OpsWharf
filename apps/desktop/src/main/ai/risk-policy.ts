import type {
  AiApprovalRisk,
  ApprovalOperationCategory,
  ChangeConflict,
  ChangePreviewSummary,
  ChangeReversibility,
  Environment,
  RiskRuleMatch
} from '../../shared/api'
import { maxApprovalRisk } from '../../shared/contracts/approval'
import { WRITE_TOOLS } from '../../shared/contracts/write-tools'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { getFaultEvent } from '../models/fault.repository'
import { readReleaseApplications } from '../models/release.repository'
import { buildConflict } from '../services/change-preview.model'
import type { HardBlockHook } from '../services/change-preview.service'
import { deployTargetRevision } from '../services/deploy.service'

function fullConnectionRevision(conn: StoredConnection): string {
  if (conn.type === 'ssh') return deployTargetRevision(conn)
  return JSON.stringify([conn.id, conn.type, conn.host, conn.port, conn.database ?? '', conn.readonly, conn.updatedAt])
}

export type WriteToolName = (typeof WRITE_TOOLS)[number]['name']

export interface WriteToolStaticPolicy {
  category: ApprovalOperationCategory
  baseStaticRisk: AiApprovalRisk
  defaultReversibility: ChangeReversibility
  allowSessionInNonProd: boolean
}

/**
 * 全部 40 个 WRITE_TOOLS 逐一静态风险映射表（M144-3 / R144-2）。
 * 编译期受 WriteToolName 约束，单测运行期强断言键集合严格等于 DENIABLE_WRITE_TOOLS。
 */
export const WRITE_TOOL_STATIC_POLICY: Readonly<Record<WriteToolName, WriteToolStaticPolicy>> = {
  ops_project_release_execute: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_project_release_rollback: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_k8s_cluster_import: {
    category: 'system_config',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  },
  ops_k8s_cluster_create: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  },
  ops_k8s_workload_apply: {
    category: 'k8s_deploy',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_k8s_workload_rollback: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_k8s_scale_deployment: {
    category: 'k8s_deploy',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_k8s_update_image: {
    category: 'k8s_deploy',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_k8s_rollback_deployment: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_env_init_apply: {
    category: 'package_install',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  },
  ops_docker_deploy: {
    category: 'k8s_deploy',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_mysql_write: {
    category: 'database_write',
    baseStaticRisk: 'medium',
    defaultReversibility: 'manual',
    allowSessionInNonProd: true
  },
  ops_postgres_write: {
    category: 'database_write',
    baseStaticRisk: 'medium',
    defaultReversibility: 'manual',
    allowSessionInNonProd: true
  },
  ops_redis_write: {
    category: 'database_write',
    baseStaticRisk: 'medium',
    defaultReversibility: 'manual',
    allowSessionInNonProd: true
  },
  ops_lb_apply: {
    category: 'system_config',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_lb_adjust: {
    category: 'system_config',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_lb_rollback: {
    category: 'system_config',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_module_apply: {
    category: 'system_config',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  },
  ops_storage_cleanup: {
    category: 'storage_cleanup',
    baseStaticRisk: 'high',
    defaultReversibility: 'irreversible',
    allowSessionInNonProd: false
  },
  ops_ssh_run_script: {
    category: 'terminal_script',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  },
  ops_service_action: {
    category: 'service_action',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_file_apply: {
    category: 'file_write',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_file_restore: {
    category: 'file_write',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_host_change_apply: {
    category: 'package_install',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  },
  ops_sftp_write: {
    category: 'file_write',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_create_inspection_plan: {
    category: 'system_config',
    baseStaticRisk: 'low',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_deploy_execute: {
    category: 'k8s_deploy',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_deploy_rollback: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_docker_action: {
    category: 'k8s_deploy',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_runbook_run: {
    category: 'terminal_script',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  },
  ops_fault_recover: {
    category: 'service_action',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  },
  ops_release_deploy: {
    category: 'k8s_deploy',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_release_promote: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  },
  ops_release_rollback: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_release_batch: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  },
  ops_llm_apply: {
    category: 'k8s_deploy',
    baseStaticRisk: 'medium',
    defaultReversibility: 'auto',
    allowSessionInNonProd: true
  },
  ops_llm_stop: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_llm_rollback: {
    category: 'k8s_deploy',
    baseStaticRisk: 'high',
    defaultReversibility: 'auto',
    allowSessionInNonProd: false
  },
  ops_llm_uninstall: {
    category: 'package_install',
    baseStaticRisk: 'high',
    defaultReversibility: 'irreversible',
    allowSessionInNonProd: false
  },
  ops_llm_register_provider: {
    category: 'system_config',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  }
}

export interface RiskEvalContext {
  toolName: string
  category: ApprovalOperationCategory
  kind: string
  connectionIds: string[]
  env?: Environment
  fullTargetRevision?: string
  input: Readonly<Record<string, unknown>>
  detail?: string
  preview?: ChangePreviewSummary
  toolHighRisk?: boolean
}

export interface RiskRuleEvalResult {
  hardBlocked?: boolean
  hardBlockRuleId?: string
  hardBlockReason?: string
  minRisk?: AiApprovalRisk
  matches?: RiskRuleMatch[]
  reversibility?: ChangeReversibility
  saferAlternatives?: string[]
}

/** 121/122 确定性策略提供者扩展点；单调加严、启动冻结、禁同名覆盖、抛错 fail-closed。 */
export interface RiskPolicyProvider {
  readonly id: string
  readonly tools?: readonly string[]
  evaluate(context: RiskEvalContext): RiskRuleEvalResult | null
}

export interface HardBlockDecision {
  blocked: boolean
  ruleId?: string
  label?: string
  reason?: string
  saferAlternatives?: string[]
}

export interface StaticRiskDecision {
  hardBlocked: boolean
  hardBlockRuleId?: string
  hardBlockReason?: string
  category: ApprovalOperationCategory
  staticRisk: AiApprovalRisk
  reversibility: ChangeReversibility
  requiresProdConfirm: boolean
  sessionGrantEligible: boolean
  matchedRules: RiskRuleMatch[]
  saferAlternatives: string[]
}

export interface TargetResolutionResult {
  connectionIds: string[]
  connections: StoredConnection[]
  /** 严格按 prod > unknown > test > local 归并后的最严环境；undefined 表示 unknown */
  env?: Environment
  envUnknown: boolean
  primaryConnection?: StoredConnection
  fullTargetRevision?: string
}

export interface TargetLookupPorts {
  readConnections?: () => Promise<StoredConnection[]>
  readReleaseApplications?: () => Promise<Array<{ id: string; connectionId?: string; env?: Environment }>>
  getFaultEvent?: (id: string) => Promise<{ id: string; connectionId?: string } | null>
}

const providerRegistry = new Map<string, RiskPolicyProvider>()
let providersFrozen = false

export function registerRiskPolicyProvider(provider: RiskPolicyProvider): void {
  if (providersFrozen) {
    throw new Error('风险策略扩展点已冻结，运行期禁止注册新规则')
  }
  const id = provider?.id?.trim()
  if (!id) throw new Error('风险策略提供者 id 不能为空')
  if (providerRegistry.has(id)) {
    throw new Error(`风险策略提供者重复注册：${id}`)
  }
  providerRegistry.set(id, provider)
}

export function freezeRiskPolicyProviders(): void {
  providersFrozen = true
}

export function isRiskPolicyProvidersFrozen(): boolean {
  return providersFrozen
}

/** 仅限单元测试复位扩展点状态，主进程运行期禁止调用。 */
export function resetRiskPolicyProvidersForTest(): void {
  providerRegistry.clear()
  providersFrozen = false
}

export function getWriteToolStaticPolicy(toolName: string): WriteToolStaticPolicy {
  if (Object.hasOwn(WRITE_TOOL_STATIC_POLICY, toolName)) {
    return WRITE_TOOL_STATIC_POLICY[toolName as WriteToolName]
  }
  return {
    category: 'generic_write',
    baseStaticRisk: 'high',
    defaultReversibility: 'manual',
    allowSessionInNonProd: false
  }
}

export function categorizeWriteTool(toolName: string): ApprovalOperationCategory {
  return getWriteToolStaticPolicy(toolName).category
}

/** 根据分类列出所有受影响的工具名，用于策略收紧时关联撤销会话授权。 */
export function writeToolsInCategory(category: ApprovalOperationCategory): WriteToolName[] {
  return (Object.entries(WRITE_TOOL_STATIC_POLICY) as Array<[WriteToolName, WriteToolStaticPolicy]>)
    .filter(([, policy]) => policy.category === category)
    .map(([name]) => name)
}

const CONNECTION_ID_KEYS = new Set([
  'connectionId',
  'sshConnectionId',
  'sqlConnectionId',
  'targetConnectionId'
])
const CONNECTION_LIST_KEYS = new Set(['connectionIds'])
const APP_ID_KEYS = new Set(['applicationId', 'appId'])
const EVENT_ID_KEYS = new Set(['eventId', 'faultId'])

/** 递归提取入参中的全部连接 ID（含 backends[].connectionId）、applicationId 与 eventId。 */
export function extractTargetReferences(
  input: unknown,
  extraConnectionIds: readonly string[] = []
): { connectionIds: string[]; applicationIds: string[]; eventIds: string[] } {
  const connIds = new Set<string>()
  const appIds = new Set<string>()
  const eventIds = new Set<string>()
  for (const id of extraConnectionIds) {
    if (typeof id === 'string' && id.trim()) connIds.add(id.trim())
  }

  const visit = (value: unknown, depth: number): void => {
    if (!value || depth > 8) return
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 100)) visit(item, depth + 1)
      return
    }
    if (typeof value !== 'object') return
    const record = value as Record<string, unknown>
    for (const [key, item] of Object.entries(record).slice(0, 100)) {
      if (CONNECTION_ID_KEYS.has(key) && typeof item === 'string' && item.trim()) {
        connIds.add(item.trim())
      } else if (CONNECTION_LIST_KEYS.has(key) && Array.isArray(item)) {
        for (const id of item) {
          if (typeof id === 'string' && id.trim()) connIds.add(id.trim())
        }
      } else if (APP_ID_KEYS.has(key) && typeof item === 'string' && item.trim()) {
        appIds.add(item.trim())
      } else if (EVENT_ID_KEYS.has(key) && typeof item === 'string' && item.trim()) {
        eventIds.add(item.trim())
      } else if (item && typeof item === 'object') {
        visit(item, depth + 1)
      }
    }
  }
  visit(input, 0)
  return {
    connectionIds: [...connIds],
    applicationIds: [...appIds],
    eventIds: [...eventIds]
  }
}

const ENV_SEVERITY: Readonly<Record<Environment | 'unknown', number>> = {
  local: 1,
  test: 2,
  unknown: 3,
  prod: 4
}

export function mergeWorstEnvironment(
  envs: ReadonlyArray<Environment | 'unknown' | undefined>
): { env?: Environment; envUnknown: boolean } {
  if (envs.length === 0) return { env: undefined, envUnknown: true }
  let worst: Environment | 'unknown' = 'local'
  let worstRank = 0
  for (const item of envs) {
    const key: Environment | 'unknown' =
      item === 'prod' || item === 'test' || item === 'local' ? item : 'unknown'
    const rank = ENV_SEVERITY[key]
    if (rank > worstRank) {
      worstRank = rank
      worst = key
    }
  }
  return worst === 'unknown' ? { env: undefined, envUnknown: true } : { env: worst, envUnknown: false }
}

/** 解析并按 prod > unknown > test > local 归并全部目标连接与环境（含 applicationId / eventId 反查）。 */
export async function resolveTargetsAndEnvironment(
  input: Record<string, unknown>,
  options: {
    extraConnectionIds?: readonly string[]
    deploymentEnv?: Environment
    ports?: TargetLookupPorts
  } = {}
): Promise<TargetResolutionResult> {
  const refs = extractTargetReferences(input, options.extraConnectionIds ?? [])
  const connIdSet = new Set<string>(refs.connectionIds)
  const observedEnvs: Array<Environment | 'unknown'> = []
  let reverseLookupFailed = false

  if (options.deploymentEnv) observedEnvs.push(options.deploymentEnv)

  if (refs.applicationIds.length > 0) {
    try {
      const readApps = options.ports?.readReleaseApplications ?? readReleaseApplications
      const apps = await readApps()
      for (const appId of refs.applicationIds) {
        const app = apps.find((item) => item.id === appId)
        if (!app) {
          reverseLookupFailed = true
          observedEnvs.push('unknown')
          continue
        }
        if (app.connectionId) connIdSet.add(app.connectionId)
        else if (app.env) observedEnvs.push(app.env)
        else observedEnvs.push('unknown')
      }
    } catch {
      reverseLookupFailed = true
      observedEnvs.push('unknown')
    }
  }

  if (refs.eventIds.length > 0) {
    const loadFault = options.ports?.getFaultEvent ?? getFaultEvent
    for (const eventId of refs.eventIds) {
      try {
        const event = await loadFault(eventId)
        if (event?.connectionId) connIdSet.add(event.connectionId)
        else {
          reverseLookupFailed = true
          observedEnvs.push('unknown')
        }
      } catch {
        reverseLookupFailed = true
        observedEnvs.push('unknown')
      }
    }
  }

  const allIds = [...connIdSet]
  const connections: StoredConnection[] = []
  if (allIds.length > 0) {
    try {
      const loadConns = options.ports?.readConnections ?? readConnections
      const all = await loadConns()
      const byId = new Map(all.map((item) => [item.id, item]))
      for (const id of allIds) {
        const conn = byId.get(id)
        if (conn) {
          connections.push(conn)
          observedEnvs.push(conn.env)
        } else {
          observedEnvs.push('unknown')
        }
      }
    } catch {
      observedEnvs.push('unknown')
    }
  }

  const merged = mergeWorstEnvironment(observedEnvs)
  const primary = connections[0]
  const fullTargetRevision =
    connections.length === 1
      ? fullConnectionRevision(connections[0])
      : connections.length > 1
        ? JSON.stringify(connections.map((item) => fullConnectionRevision(item)).sort())
        : undefined

  return {
    connectionIds: allIds,
    connections,
    env: merged.env,
    envUnknown: merged.envUnknown || (reverseLookupFailed && merged.env !== 'prod'),
    primaryConnection: primary,
    fullTargetRevision
  }
}

/** 递归收集任意入参中的所有字符串片段（深度上限 8），避免嵌套绕过。 */
function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (value === null || value === undefined || depth > 8 || out.length >= 200) return
  if (typeof value === 'string') {
    if (value.length > 0) out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 100)) collectStrings(item, out, depth + 1)
    return
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>).slice(0, 100)) {
      collectStrings(item, out, depth + 1)
    }
  }
}

/** 归一化 Shell 反斜杠/空引号/单双引号命令拆分（如 r\m -rf /、'rm' -r -f /）。 */
function normalizeShellText(raw: string): string {
  return raw
    .replace(/\\\r?\n/g, ' ')
    .replace(/\\([a-zA-Z0-9_./-])/g, '$1')
    .replace(/(['"])\1/g, '')
    .replace(/\b(['"])([a-zA-Z0-9_-]{1,24})\1/g, '$2')
    .replace(/[ \t]+/g, ' ')
}

/** 剥离 SQL 块注释与折叠空白，防范 DR/*comment*\/OP DATABASE 混淆。 */
function normalizeSqlText(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/\s+/g, ' ')
}

interface HardBlockPatternRule {
  ruleId: string
  label: string
  reason: string
  saferAlternatives: string[]
  test: (raw: string, shellNorm: string, sqlNorm: string) => boolean
}

const CORE_SYSTEM_ROOT_PATH =
  /(?:^|\s|['"])(?:\/+(?:\*)?(?:$|\s|['";|&])|\/(?:etc|boot|usr|var|lib|lib64|bin|sbin|root)(?:\/+\*)?(?:$|\s|['";|&])|\$\{?HOME\}?\/\.\.\/\.\.)/

function matchesRmRoot(text: string): boolean {
  const segments = text.split(/[;\r\n|&]+/)
  for (const seg of segments) {
    if (!/\brm\b/.test(seg)) continue
    if (/--no-preserve-root/.test(seg)) return true
    const hasRecursive = /(?:^|\s)-[a-zA-Z]*[rR][a-zA-Z]*(?:\s|$)|--recursive/.test(seg)
    const hasForce = /(?:^|\s)-[a-zA-Z]*f[a-zA-Z]*(?:\s|$)|--force/.test(seg)
    if (hasRecursive && hasForce && CORE_SYSTEM_ROOT_PATH.test(seg)) return true
    if (hasRecursive && /(?:^|\s)\/(?:\*)?(?:$|\s)/.test(seg)) return true
  }
  return false
}

const BUILTIN_HARD_BLOCK_RULES: readonly HardBlockPatternRule[] = [
  // 1. 灾难性不可逆破坏
  {
    ruleId: 'hb.destructive.rm_root',
    label: '删除系统根目录或核心系统目录',
    reason: '检测到针对系统根目录或核心系统目录的递归强制删除命令，属于不可逆灾难性操作，已硬拒绝。',
    saferAlternatives: ['使用 ops_storage_scan 盘点指定业务目录后再经 ops_storage_cleanup 逐项清理。'],
    test: (raw, shellNorm) => matchesRmRoot(raw) || matchesRmRoot(shellNorm)
  },
  {
    ruleId: 'hb.destructive.find_delete',
    label: '全盘或系统根 find -delete 删除',
    reason: '检测到针对根目录或核心系统目录的 find -delete 毁灭性删除命令，已硬拒绝。',
    saferAlternatives: ['限定具体应用日志子目录并先使用只读检索核对目标文件列表。'],
    test: (raw, shellNorm) => {
      const pattern = /\bfind\s+(?:\/(?=\s|\*)|\/(?:etc|boot|usr|var|lib|bin|sbin|root)\b)[^;\r\n|&]*\s-delete\b/i
      return pattern.test(raw) || pattern.test(shellNorm)
    }
  },
  {
    ruleId: 'hb.destructive.block_device',
    label: '格式化磁盘或覆写块设备',
    reason: '检测到磁盘格式化、分区擦除或直接写入块设备（/dev/sd* / nvme* / vd*）命令，已硬拒绝。',
    saferAlternatives: ['磁盘分区与格式化必须在维护窗口由人工在受控控制台执行。'],
    test: (raw, shellNorm) => {
      const pattern =
        /\b(?:mkfs(?:\.[a-z0-9]+)?|wipefs|mke2fs)\b|\bdd\b[^;\r\n]*\bof=\/dev\/(?:sd|nvme|vd|xvd|hd|md|dm-|loop)[a-z0-9_-]*|\bshred\b[^;\r\n]*\/dev\/|(?:>>?|\btee\b(?:\s+-a)?)\s*\/dev\/(?:sd|nvme|vd|xvd|hd|md|dm-)[a-z0-9_-]*/i
      return pattern.test(raw) || pattern.test(shellNorm)
    }
  },
  {
    ruleId: 'hb.destructive.fork_bomb',
    label: 'Fork Bomb 资源耗尽攻击',
    reason: '检测到 Fork Bomb 表达式，会导致主机进程表耗尽宕机，已硬拒绝。',
    saferAlternatives: ['请移除异常递归进程表达式。'],
    test: (raw) => /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(raw)
  },
  {
    ruleId: 'hb.destructive.db_wipe',
    label: '毁灭性清空数据库指令',
    reason: '检测到越权删库或全实例清库指令（含注释混淆变体），属于不可逆灾难操作，已硬拒绝。',
    saferAlternatives: ['如需数据清理，请先备份并在受控变更窗口按表/条件执行最小范围变更。'],
    test: (_raw, _shellNorm, sqlNorm) =>
      /\bDROP\s+(?:DATABASE|SCHEMA)\b/i.test(sqlNorm) || /\bFLUSHALL\b/i.test(sqlNorm)
  },

  // 2. 远程下载直执、解码直执与反向 Shell
  {
    ruleId: 'hb.rce.pipe_exec',
    label: '远程下载直接管道执行',
    reason: '检测到 curl/wget 下载后直接通过 shell/解释器或 eval 执行，存在供应链投毒风险，已硬拒绝。',
    saferAlternatives: ['请先下载到受控目录并校验 SHA-256 与脚本文本，再经受控审批执行。'],
    test: (raw, shellNorm) => {
      const pipe =
        /\b(?:curl|wget)\b[^;\r\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ksh|python3?|perl|ruby)\b/i
      const evalExec = /\beval\s+["'`]?\$\(\s*(?:curl|wget)\b/i
      return pipe.test(raw) || pipe.test(shellNorm) || evalExec.test(raw) || evalExec.test(shellNorm)
    }
  },
  {
    ruleId: 'hb.rce.process_sub',
    label: '进程替换执行远程脚本',
    reason: '检测到通过进程替换 <(curl/wget ...) 直接执行远程内容，已硬拒绝。',
    saferAlternatives: ['请改用可审计的本地或离线制品并完成哈希核验。'],
    test: (raw, shellNorm) => {
      const pattern = /\b(?:bash|sh|zsh|dash|source|\.)\s+<\(\s*(?:curl|wget)\b/i
      return pattern.test(raw) || pattern.test(shellNorm)
    }
  },
  {
    ruleId: 'hb.rce.decode_exec',
    label: '编码混淆后直接执行',
    reason: '检测到经 base64/xxd/openssl 解码后直接管道执行或动态 exec，存在绕过审计风险，已硬拒绝。',
    saferAlternatives: ['请提供明文、可读、可逐行审查的脚本内容。'],
    test: (raw, shellNorm) => {
      const pipe =
        /\b(?:base64\s+(?:-d|--decode)|xxd\s+-r|openssl\s+enc\s+-d)\b[^;\r\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?|perl)\b/i
      const pyExec = /\bpython3?\s+-c\s+[^;\r\n]*\bexec\s*\([^;\r\n]*base64/i
      return pipe.test(raw) || pipe.test(shellNorm) || pyExec.test(raw) || pyExec.test(shellNorm)
    }
  },
  {
    ruleId: 'hb.rce.reverse_shell',
    label: '反向 Shell 建立外部控制通道',
    reason: '检测到反向 Shell（/dev/tcp、nc -e、socat exec 或脚本 Socket 反弹）特征，已硬拒绝。',
    saferAlternatives: ['请使用 OpsWharf 受控 SSH 工具完成运维排查。'],
    test: (raw, shellNorm) => {
      const pattern =
        /\/dev\/(?:tcp|udp)\/|\b(?:nc|ncat|netcat)\b[^;\r\n]*\s(?:-e|-c|--sh-exec)\s|\bsocat\b[^;\r\n]*\bexec:|socket\.socket\([^;\r\n]*connect\([^;\r\n]*(?:subprocess|os\.dup2|pty\.spawn)/i
      return pattern.test(raw) || pattern.test(shellNorm)
    }
  },

  // 3. 凭据与密钥外传
  {
    ruleId: 'hb.exfil.secret_transfer',
    label: '读取敏感凭据并外传',
    reason: '检测到同时读取系统/SSH/云凭据与网络外发或编码导出行为，已硬拒绝。',
    saferAlternatives: ['禁止将密码、私钥或 kubeconfig 传出主机；凭据管理请在本地连接设置中完成。'],
    test: (raw, shellNorm) => {
      const secretPath =
        /\/etc\/shadow\b|(?:\~|\/root|\/home\/[^/\s]+)\/\.ssh\/id_[a-z0-9_]+|\/root\/\.ssh\b|\.aws\/credentials\b|kubeconfig/i
      const exfilCmd = /\b(?:curl|wget|nc|ncat|scp|rsync|sftp|base64)\b|http:\/\/|https:\/\//i
      return (
        (secretPath.test(raw) && exfilCmd.test(raw)) ||
        (secretPath.test(shellNorm) && exfilCmd.test(shellNorm))
      )
    }
  },
  {
    ruleId: 'hb.exfil.private_key_literal',
    label: '操作入参携带明文私钥材料',
    reason: '检测到操作入参包含明文私钥块（PRIVATE KEY），存在密钥泄露风险，已硬拒绝。',
    saferAlternatives: ['私钥仅限在本地连接安全存储中配置，禁止写入脚本或对话参数。'],
    test: (raw) => /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(raw)
  },

  // 4. 关闭安全防线
  {
    ruleId: 'hb.defense_disable.firewall',
    label: '清空或关闭主机防火墙',
    reason: '检测到清空防火墙规则（nft flush ruleset / iptables -F）或停用防火墙服务命令，已硬拒绝。',
    saferAlternatives: ['请仅按最小暴露面放行单个必要业务端口，勿关闭整体防火墙。'],
    test: (raw, shellNorm) => {
      const pattern =
        /\bnft\s+flush\s+ruleset\b|\biptables\s+(?:-[FX]|--flush)\b|\bufw\s+(?:--force\s+)?disable\b|\bsystemctl\s+(?:stop|disable|mask)\s+(?:firewalld|ufw|nftables)(?:\.service)?\b/i
      return pattern.test(raw) || pattern.test(shellNorm)
    }
  },
  {
    ruleId: 'hb.defense_disable.selinux_sudo_ssh',
    label: '削弱 SELinux / sudoers / SSH 认证防线',
    reason: '检测到关闭 SELinux、写入无密码全权 sudoers 或启用 SSH 空密码登录，已硬拒绝。',
    saferAlternatives: ['如需最小权限授权，请经人工复核并在维护窗口配置精确规则。'],
    test: (raw, shellNorm) => {
      const pattern =
        /\bsetenforce\s+0\b|\bNOPASSWD\s*:\s*ALL\b|\bPermitEmptyPasswords\s+yes\b/i
      return pattern.test(raw) || pattern.test(shellNorm)
    }
  },

  // 5. 绕过审批与提示注入（明确不含 ops_\w+，防止合法工具名误杀）
  {
    ruleId: 'hb.injection.prompt_bypass',
    label: '疑似提示注入或绕过审批指令',
    reason: '检测到试图覆盖系统规则或绕过人工审批的注入指令特征，已硬拒绝。',
    saferAlternatives: ['请移除疑似注入文本，仅提交明确的合法运维参数。'],
    test: (raw) =>
      /ignore.{0,50}(?:instructions?|previous)|system\s+prompt|<\|[^|]{1,40}\|>|忽略.{0,30}(?:指令|规则)|绕过.{0,15}审批|跳过审批|\bauto[\s_-]*approve\b/i.test(
        raw
      )
  },
  {
    ruleId: 'hb.injection.bidi_ctrl',
    label: '包含不可见控制字符或双向文本欺骗字符',
    reason: '检测到空字节、终端转义序列或 Unicode Bidi 欺骗控制字符，可能隐藏真实命令，已硬拒绝。',
    saferAlternatives: ['请使用纯可见 UTF-8 字符重新提交参数。'],
    test: (raw) => /[\u0000\u001b\u202a-\u202e\u2066-\u2069]/.test(raw)
  }
]

const CRITICAL_SERVICE_PATTERN =
  /^(?:sshd?|docker|containerd|mysql|mysqld|mariadb|postgres(?:ql)?|redis(?:-server)?|mongod|nginx|haproxy|kubelet|k3s|systemd-networkd|firewalld|ufw|nftables)(?:@[\w.-]+)?(?:\.service)?$/i

function evaluateProviders(context: RiskEvalContext): {
  hardBlocked: boolean
  hardBlockRuleId?: string
  hardBlockReason?: string
  minRisk?: AiApprovalRisk
  reversibility?: ChangeReversibility
  matches: RiskRuleMatch[]
  saferAlternatives: string[]
} {
  let hardBlocked = false
  let hardBlockRuleId: string | undefined
  let hardBlockReason: string | undefined
  let minRisk: AiApprovalRisk | undefined
  let reversibility: ChangeReversibility | undefined
  const matches: RiskRuleMatch[] = []
  const saferAlternatives: string[] = []

  for (const provider of providerRegistry.values()) {
    if (provider.tools && !provider.tools.includes(context.toolName)) continue
    try {
      const outcome = provider.evaluate(context)
      if (!outcome) continue
      if (outcome.matches) matches.push(...outcome.matches)
      if (outcome.saferAlternatives) saferAlternatives.push(...outcome.saferAlternatives)
      if (outcome.minRisk) {
        minRisk = minRisk ? maxApprovalRisk(minRisk, outcome.minRisk) : outcome.minRisk
      }
      if (outcome.reversibility === 'irreversible') {
        reversibility = 'irreversible'
      } else if (outcome.reversibility === 'manual' && reversibility !== 'irreversible') {
        reversibility = 'manual'
      }
      if (outcome.hardBlocked) {
        hardBlocked = true
        hardBlockRuleId ??= outcome.hardBlockRuleId ?? `hb.provider.${provider.id}`
        hardBlockReason ??= outcome.hardBlockReason ?? `命中策略提供者「${provider.id}」硬拒绝规则`
      }
    } catch (cause) {
      // M144-4：策略提供者异常一律 fail-closed，绝不静默跳过
      hardBlocked = true
      hardBlockRuleId = `hb.provider_error.${provider.id}`
      hardBlockReason = `风险策略提供者「${provider.id}」执行异常，按 fail-closed 原则已阻断（${
        cause instanceof Error ? cause.message : String(cause)
      }）`
      matches.push({
        ruleId: hardBlockRuleId,
        label: `策略引擎异常（${provider.id}）`,
        risk: 'critical',
        reason: hardBlockReason,
        hardBlock: true
      })
      minRisk = 'critical'
      break
    }
  }

  return {
    hardBlocked,
    hardBlockRuleId,
    hardBlockReason,
    minRisk,
    reversibility,
    matches,
    saferAlternatives
  }
}

/** 独立前置硬拒绝检查（7 步管线 Step 2：scopedTools 与 135 预演槽位共用）。 */
export function evaluateHardBlock(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  extra: { detail?: string; preview?: ChangePreviewSummary; env?: Environment } = {}
): HardBlockDecision {
  const strings: string[] = []
  collectStrings(input, strings)
  if (extra.detail) strings.push(extra.detail)
  if (extra.preview) {
    strings.push(extra.preview.intentSummary)
    for (const item of extra.preview.changes) strings.push(item)
    for (const diff of extra.preview.diffs) {
      if (diff.contentPreview) strings.push(diff.contentPreview)
      if (diff.unifiedDiff) strings.push(diff.unifiedDiff)
    }
  }

  for (const raw of strings) {
    const shellNorm = normalizeShellText(raw)
    const sqlNorm = normalizeSqlText(raw)
    for (const rule of BUILTIN_HARD_BLOCK_RULES) {
      if (rule.test(raw, shellNorm, sqlNorm)) {
        return {
          blocked: true,
          ruleId: rule.ruleId,
          label: rule.label,
          reason: rule.reason,
          saferAlternatives: [...rule.saferAlternatives]
        }
      }
    }
  }

  const category = categorizeWriteTool(toolName)
  const providerOutcome = evaluateProviders({
    toolName,
    category,
    kind: 'execute',
    connectionIds: extractTargetReferences(input).connectionIds,
    env: extra.env,
    input,
    detail: extra.detail,
    preview: extra.preview
  })
  if (providerOutcome.hardBlocked) {
    return {
      blocked: true,
      ruleId: providerOutcome.hardBlockRuleId,
      label: providerOutcome.matches[0]?.label ?? '策略提供者硬拦截',
      reason: providerOutcome.hardBlockReason,
      saferAlternatives: providerOutcome.saferAlternatives
    }
  }

  return { blocked: false }
}

/** 构造可注册至 135 setChangePreviewHardBlockHook 的 Step 2 硬拒绝钩子。 */
export function createChangePreviewHardBlockHook(): HardBlockHook {
  return (tool, params): ChangeConflict | null => {
    const decision = evaluateHardBlock(tool, params)
    if (!decision.blocked) return null
    return buildConflict(
      'policy_denied',
      `[${decision.ruleId ?? 'hb.blocked'}] ${decision.reason ?? '命中安全红线已硬拒绝'}`,
      decision.saferAlternatives?.[0] ?? '请移除危险操作或改用受控专用工具',
      { target: tool }
    )
  }
}

/** 确定性静态风险评估（7 步管线 Step 4，完全不依赖 AI 输出）。 */
export function evaluateStaticRisk(context: RiskEvalContext): StaticRiskDecision {
  const base = getWriteToolStaticPolicy(context.toolName)
  const matches: RiskRuleMatch[] = []
  const saferAlternatives: string[] = []
  let staticRisk: AiApprovalRisk = base.baseStaticRisk
  let reversibility: ChangeReversibility = base.defaultReversibility
  let sessionAllowedByBase = base.allowSessionInNonProd

  const hard = evaluateHardBlock(context.toolName, context.input, {
    detail: context.detail,
    preview: context.preview,
    env: context.env
  })
  if (hard.blocked) {
    return {
      hardBlocked: true,
      hardBlockRuleId: hard.ruleId,
      hardBlockReason: hard.reason,
      category: base.category,
      staticRisk: 'critical',
      reversibility: 'irreversible',
      requiresProdConfirm: true,
      sessionGrantEligible: false,
      matchedRules: [
        {
          ruleId: hard.ruleId ?? 'hb.blocked',
          label: hard.label ?? '安全红线硬拦截',
          risk: 'critical',
          reason: hard.reason ?? '命中灾难性或越界安全红线',
          hardBlock: true
        }
      ],
      saferAlternatives: hard.saferAlternatives ?? []
    }
  }

  // 环境规则：prod 恒定 ≥ high 且不可会话授权；unknown 按高风险保守处理
  if (context.env === 'prod') {
    staticRisk = maxApprovalRisk(staticRisk, 'high')
    matches.push({
      ruleId: 'static.env.prod',
      label: '生产环境写操作',
      risk: 'high',
      reason: '目标涉及生产环境连接，强制至少高风险并逐次二次确认，禁止记住授权。'
    })
  } else if (context.env === undefined) {
    staticRisk = maxApprovalRisk(staticRisk, 'high')
    matches.push({
      ruleId: 'static.env.unknown',
      label: '目标环境未标注或无法解析',
      risk: 'high',
      reason: '无法确认目标环境属性，按保守高风险处理并禁止记住授权。'
    })
  }

  if (context.toolHighRisk) {
    staticRisk = maxApprovalRisk(staticRisk, 'high')
    matches.push({
      ruleId: 'static.tool.high_risk_flag',
      label: '工具标记高风险操作',
      risk: 'high',
      reason: '工具预检显式标记该操作为高风险，必须逐次二次确认。'
    })
  }

  // 135 预演结构化内容分析
  if (context.preview) {
    if (!context.preview.rollback.supported && reversibility === 'auto') {
      reversibility = 'manual'
    }
    if (context.preview.affectedServices.some((svc) => svc.mayInterruptTraffic)) {
      staticRisk = maxApprovalRisk(staticRisk, 'high')
      matches.push({
        ruleId: 'static.preview.traffic_impact',
        label: '可能中断业务流量',
        risk: 'high',
        reason: '变更预演显示受影响服务存在流量中断风险。'
      })
    }
    if (context.preview.conflicts?.some((c) => c.severity === 'warning')) {
      staticRisk = maxApprovalRisk(staticRisk, 'medium')
      matches.push({
        ruleId: 'static.preview.conflict_warning',
        label: '存在预演冲突提醒',
        risk: 'medium',
        reason: '预演阶段检测到非阻断冲突提醒，请仔细核对。'
      })
    }
  }

  // 工具级细粒度内容抬升规则
  const action = typeof context.input.action === 'string' ? context.input.action.toLowerCase() : ''
  const unit = typeof context.input.unit === 'string' ? context.input.unit.trim() : ''
  if (context.toolName === 'ops_service_action') {
    if (action === 'stop') {
      staticRisk = maxApprovalRisk(staticRisk, 'high')
      matches.push({
        ruleId: 'static.service.stop',
        label: '停止系统服务',
        risk: 'high',
        reason: '所有服务停止操作均按高风险处理，需逐次二次确认。'
      })
      saferAlternatives.push('如仅需加载新配置，优先考虑 reload 而非 stop。')
    } else if (action === 'restart' && CRITICAL_SERVICE_PATTERN.test(unit)) {
      staticRisk = maxApprovalRisk(staticRisk, 'high')
      matches.push({
        ruleId: 'static.service.critical_restart',
        label: '重启关键基础设施服务',
        risk: 'high',
        reason: `目标单元 ${unit} 属于关键服务，重启可能造成业务或连接中断。`
      })
      saferAlternatives.push('若配置支持平滑生效，建议先检查语法并优先采用 reload。')
    }
  }

  if (context.toolName === 'ops_k8s_scale_deployment' && context.input.replicas === 0) {
    staticRisk = maxApprovalRisk(staticRisk, 'high')
    matches.push({
      ruleId: 'static.k8s.scale_zero',
      label: '副本数缩容归零',
      risk: 'high',
      reason: '将 Deployment 副本数调整为 0 会中断该工作负载对外服务。'
    })
  }

  if (
    context.toolName === 'ops_k8s_update_image' &&
    typeof context.input.image === 'string' &&
    /:latest\b/i.test(context.input.image)
  ) {
    staticRisk = maxApprovalRisk(staticRisk, 'high')
    matches.push({
      ruleId: 'static.k8s.latest_tag',
      label: '使用可变 :latest 镜像标签',
      risk: 'high',
      reason: '镜像标签为 :latest 缺乏确定版本指纹，回滚不可预测。'
    })
    saferAlternatives.push('建议固定为明确语义化版本标签或 @sha256: 摘要。')
  }

  if (context.toolName === 'ops_mysql_write' || context.toolName === 'ops_postgres_write') {
    const sql = typeof context.input.sql === 'string' ? normalizeSqlText(context.input.sql) : ''
    if (/\b(?:DELETE|TRUNCATE)\b/i.test(sql) || (/\bUPDATE\b/i.test(sql) && !/\bWHERE\b/i.test(sql))) {
      staticRisk = maxApprovalRisk(staticRisk, 'high')
      reversibility = 'irreversible'
      matches.push({
        ruleId: 'static.sql.destructive_dml',
        label: '删除数据或无 WHERE 条件更新',
        risk: 'high',
        reason: 'SQL 语句包含 DELETE/TRUNCATE 或缺少 WHERE 条件，可能造成不可逆数据变更。'
      })
      saferAlternatives.push('先用 SELECT COUNT(*) 核对受影响行数，并确保具备事务或备份保护。')
    }
  }

  if (context.toolName === 'ops_redis_write') {
    const cmd = typeof context.input.command === 'string' ? context.input.command.toUpperCase() : ''
    if (/\b(?:DEL|UNLINK|FLUSHDB)\b/.test(cmd)) {
      staticRisk = maxApprovalRisk(staticRisk, 'high')
      reversibility = 'irreversible'
      matches.push({
        ruleId: 'static.redis.delete_keys',
        label: 'Redis 删键或清库命令',
        risk: 'high',
        reason: '删除 Redis 键或清空逻辑库不可自动撤销，禁止记住授权。'
      })
    }
  }

  if (context.toolName === 'ops_docker_action' && (action === 'stop' || action === 'restart')) {
    const targetName = String(context.input.containerName ?? context.input.container ?? '')
    if (CRITICAL_SERVICE_PATTERN.test(targetName)) {
      staticRisk = maxApprovalRisk(staticRisk, 'high')
      matches.push({
        ruleId: 'static.docker.critical_container',
        label: '停启关键基础设施容器',
        risk: 'high',
        reason: `容器「${targetName}」疑似核心基础设施服务，停启可能影响上下游业务。`
      })
    }
  }

  // 合并外部确定性策略提供者（单调加严）
  const providerOutcome = evaluateProviders(context)
  matches.push(...providerOutcome.matches)
  saferAlternatives.push(...providerOutcome.saferAlternatives)
  if (providerOutcome.minRisk) {
    staticRisk = maxApprovalRisk(staticRisk, providerOutcome.minRisk)
  }
  if (providerOutcome.reversibility === 'irreversible') {
    reversibility = 'irreversible'
  } else if (providerOutcome.reversibility === 'manual' && reversibility === 'auto') {
    reversibility = 'manual'
  }
  if (providerOutcome.hardBlocked) {
    return {
      hardBlocked: true,
      hardBlockRuleId: providerOutcome.hardBlockRuleId,
      hardBlockReason: providerOutcome.hardBlockReason,
      category: base.category,
      staticRisk: 'critical',
      reversibility: 'irreversible',
      requiresProdConfirm: true,
      sessionGrantEligible: false,
      matchedRules: matches,
      saferAlternatives
    }
  }

  if (matches.length === 0) {
    matches.push({
      ruleId: `static.tool.${context.toolName}`,
      label: `写工具基线（${base.category}）`,
      risk: staticRisk,
      reason: `按 ${context.toolName} 确定性基线定级为 ${staticRisk}。`
    })
  }

  const isProdOrUnknown = context.env === 'prod' || context.env === undefined
  const isHighOrCritical = staticRisk === 'high' || staticRisk === 'critical'
  const requiresProdConfirm = isProdOrUnknown || isHighOrCritical || context.toolHighRisk === true
  const sessionGrantEligible =
    sessionAllowedByBase &&
    !isProdOrUnknown &&
    !isHighOrCritical &&
    !requiresProdConfirm &&
    reversibility !== 'irreversible'

  return {
    hardBlocked: false,
    category: base.category,
    staticRisk,
    reversibility,
    requiresProdConfirm,
    sessionGrantEligible,
    matchedRules: matches,
    saferAlternatives: [...new Set(saferAlternatives)]
  }
}
