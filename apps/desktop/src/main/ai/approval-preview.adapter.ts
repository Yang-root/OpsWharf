import { randomUUID } from 'node:crypto'
import type {
  ChangeDiffItem,
  ChangeDiffKind,
  ChangePreviewSummary,
  ChangeResourceType,
  Environment
} from '../../shared/api'
import { WRITE_TOOLS } from '../../shared/contracts/write-tools'
import { redactParamsForHash } from '../services/change-preview.adapters'
import { formatRevisionShort, isSha256Hex, sha256Hex } from '../services/change-preview.model'
import { maskSensitive } from './mask'

const MAX_DIFF_PREVIEW_CHARS = 4096

function inferResourceType(tool: string): ChangeResourceType {
  if (tool.startsWith('ops_k8s_cluster_')) return 'k8s_cluster'
  if (tool.startsWith('ops_k8s_')) return 'k8s_workload'
  if (tool.startsWith('ops_lb_')) return 'load_balancer'
  if (tool.startsWith('ops_llm_')) return 'llm_service'
  if (tool.startsWith('ops_release_') || tool.startsWith('ops_project_release_')) return 'release_app'
  if (tool.startsWith('ops_fault_') || tool === 'ops_docker_action') return 'docker_container'
  if (tool === 'ops_docker_deploy' || tool.startsWith('ops_deploy_')) return 'docker_compose'
  if (tool === 'ops_env_init_apply') return 'docker_env'
  if (tool === 'ops_service_action') return 'host_service'
  if (tool === 'ops_ssh_run_script') return 'host_script'
  if (tool === 'ops_storage_cleanup') return 'host_storage'
  if (tool === 'ops_host_change_apply') return 'host_package'
  if (tool === 'ops_sftp_write' || tool.startsWith('ops_file_')) return 'host_file'
  if (tool === 'ops_mysql_write' || tool === 'ops_postgres_write') return 'database_sql'
  if (tool === 'ops_redis_write') return 'redis_key'
  if (tool === 'ops_create_inspection_plan') return 'inspection_plan'
  if (tool === 'ops_module_apply') return 'module_config'
  return 'runbook'
}

function inferDiffKind(tool: string): ChangeDiffKind {
  if (tool === 'ops_ssh_run_script' || tool === 'ops_storage_cleanup' || tool === 'ops_runbook_run') return 'script'
  if (tool === 'ops_mysql_write' || tool === 'ops_postgres_write') return 'sql'
  if (tool === 'ops_redis_write') return 'redis'
  if (tool === 'ops_service_action') return 'systemd_unit'
  if (tool === 'ops_docker_deploy' || tool.startsWith('ops_deploy_')) return 'compose'
  if (tool.startsWith('ops_k8s_')) return 'manifest'
  if (tool === 'ops_create_inspection_plan') return 'schedule'
  if (tool === 'ops_module_apply' || tool.startsWith('ops_lb_') || tool === 'ops_llm_register_provider') return 'module'
  if (tool === 'ops_sftp_write' || tool.startsWith('ops_file_')) return 'file'
  return 'config'
}

/**
 * 计算 144 单次执行载荷确定性指纹（64 位小写 hex）。
 * actionHash 留在 AiApprovalRequest / AgentTaskApprovalRequest，不写入 ChangePreviewSummary。
 */
export function computeApprovalActionHash(input: {
  toolName: string
  connectionIds: readonly string[]
  fullTargetRevision?: string
  params: Record<string, unknown>
  previewPlanHash?: string
  previewHash?: string
}): string {
  return sha256Hex({
    v: 1,
    toolName: input.toolName,
    connectionIds: [...input.connectionIds].sort(),
    fullTargetRevision: input.fullTargetRevision ?? '',
    params: redactParamsForHash(input.params),
    previewPlanHash: input.previewPlanHash ?? '',
    previewHash: input.previewHash ?? ''
  })
}

export interface PreviewValidationResult {
  valid: boolean
  reason?: string
}

/** 校验 135 ChangePreviewSummary：必须为 ready、未过期、无阻断冲突且绑定哈希一致。 */
export function validateChangePreviewForApproval(
  preview: ChangePreviewSummary | undefined,
  options: {
    expectedPlanHash?: string
    contextPlanHash?: unknown
    now?: number
  } = {}
): PreviewValidationResult {
  if (!preview) return { valid: true }
  const now = options.now ?? Date.now()
  if (preview.status !== 'ready') {
    return { valid: false, reason: '变更预演状态非 ready，请重新预演' }
  }
  if (preview.expiresAt <= now) {
    return { valid: false, reason: '变更预演已过期，请重新预演' }
  }
  if (preview.conflicts?.some((item) => item.severity === 'blocking')) {
    return { valid: false, reason: '变更预演存在阻断级冲突，禁止进入执行' }
  }
  if (options.expectedPlanHash && preview.planHash !== options.expectedPlanHash) {
    return { valid: false, reason: '预演 planHash 与审批请求不一致，请重新预演' }
  }
  if (isSha256Hex(options.contextPlanHash) && preview.planHash !== options.contextPlanHash) {
    return { valid: false, reason: '预演 planHash 与工具入参计划哈希不一致，请重新预演' }
  }
  return { valid: true }
}

/**
 * R144-1 回退适配：当旧工具未提供 135 原生 ChangePreviewSummary（或 diffs 为空但有 detail）时，
 * 构造严格符合 135/spec.md §5.1 结构的 ChangePreviewSummary：
 * - source 标记为 'tool_preview'
 * - 详情封装为单条 ChangeDiffItem 且显式携带 untrusted: true，供 ChangePreviewBlock.tsx 统一渲染。
 */
export function ensureChangePreviewSummary(input: {
  toolName: string
  title: string
  detail?: string
  existing?: ChangePreviewSummary
  planHash: string
  connectionId?: string
  connectionName?: string
  env?: Environment
  fullTargetRevision?: string
  expiresAt?: number
}): ChangePreviewSummary {
  const maskedDetail = input.detail ? maskSensitive(input.detail).trim() : ''
  const truncated = maskedDetail.length > MAX_DIFF_PREVIEW_CHARS
  const detailPreview = truncated ? maskedDetail.slice(0, MAX_DIFF_PREVIEW_CHARS) : maskedDetail

  if (input.existing) {
    if (input.existing.diffs.length > 0 || !detailPreview) {
      return input.existing
    }
    const fallbackDiff: ChangeDiffItem = {
      kind: inferDiffKind(input.toolName),
      target: input.existing.target.resourceId ?? input.title,
      operation: 'execute',
      contentPreview: detailPreview,
      truncated,
      untrusted: true
    }
    return {
      ...input.existing,
      source: input.existing.source ?? 'tool_preview',
      diffs: [fallbackDiff]
    }
  }

  const meta = WRITE_TOOLS.find((item) => item.name === input.toolName)
  const diffs: ChangeDiffItem[] = detailPreview
    ? [
        {
          kind: inferDiffKind(input.toolName),
          target: input.title,
          operation: 'execute',
          contentPreview: detailPreview,
          truncated,
          untrusted: true
        }
      ]
    : []

  return {
    previewId: `tool-preview:${randomUUID()}`,
    planHash: input.planHash,
    previewHash: input.planHash,
    source: 'tool_preview',
    tool: input.toolName,
    status: 'ready',
    intentSummary: maskSensitive(input.title),
    target: {
      ...(input.connectionId ? { connectionId: input.connectionId } : {}),
      ...(input.connectionName ? { connectionName: input.connectionName } : {}),
      ...(input.env ? { env: input.env } : {}),
      ...(input.fullTargetRevision ? { targetRevision: formatRevisionShort(input.fullTargetRevision) } : {}),
      resourceType: inferResourceType(input.toolName),
      resourceId: maskSensitive(input.title)
    },
    changes: [meta?.hint ?? maskSensitive(input.title)],
    diffs,
    packageChanges: [],
    affectedServices: [],
    conflicts: [],
    warnings: [],
    verification: {
      mode: 'manual',
      checks: ['执行后核对工具返回回执与目标实际状态']
    },
    rollback: {
      supported: false,
      automatic: false,
      backupWillBeCreated: false,
      summary: '请按审批详情中的恢复或人工接管指引处理'
    },
    evidenceRef: `preview:${randomUUID()}`,
    expiresAt: input.expiresAt ?? Date.now() + 60_000
  }
}
