import type {
  AiApprovalRisk,
  ApprovalRiskAssessment,
  ChangePreviewSummary,
  Environment
} from '../../shared/api'
import { APPROVAL_RISK_RANK, maxApprovalRisk } from '../../shared/contracts/approval'
import { WRITE_TOOLS } from '../../shared/contracts/write-tools'
import { maskSensitive } from './mask'
import type { StaticRiskDecision } from './risk-policy'

/** 可选的异步只读 AI 风险润色钩子（≤ 3s 超时静默降级，永不降低 staticRisk）。 */
export type OptionalAiRiskEnricher = (input: {
  toolName: string
  title: string
  env?: Environment
  intentSummary: string
  staticRisk: AiApprovalRisk
}) => Promise<{
  aiRisk?: AiApprovalRisk
  intentSummary?: string
  reasons?: string[]
  impactScope?: string
  saferAlternatives?: string[]
} | null>

let aiRiskEnricher: OptionalAiRiskEnricher | null = null
const AI_ENRICH_TIMEOUT_MS = 3_000

export function setOptionalAiRiskEnricher(enricher: OptionalAiRiskEnricher | null): void {
  aiRiskEnricher = enricher
}

function cleanText(value: string, max = 300): string {
  const masked = maskSensitive(value.trim())
  return masked.length <= max ? masked : `${masked.slice(0, max - 1)}…`
}

function defaultRollbackStrategy(
  reversibility: StaticRiskDecision['reversibility'],
  preview?: ChangePreviewSummary
): string {
  if (preview?.rollback?.summary?.trim()) return cleanText(preview.rollback.summary, 240)
  if (reversibility === 'irreversible') return '该操作不可自动回滚，执行前请务必确认已完成备份与维护窗口审批。'
  if (reversibility === 'auto') return '写前保留原状态或支持经对应受控恢复工具回滚。'
  return '执行后若异常请按备份记录人工核对与恢复，禁止盲目重放。'
}

function defaultVerifyStrategy(preview?: ChangePreviewSummary): string {
  if (preview?.verification?.checks?.length) {
    return cleanText(preview.verification.checks.join('；'), 240)
  }
  return '执行完成后自动核对工具回执及目标状态，缺证据或超时转人工核对。'
}

function buildImpactScope(
  toolName: string,
  targetLabel: string,
  env: Environment | undefined,
  preview?: ChangePreviewSummary
): string {
  const envLabel = env === 'prod' ? '生产环境' : env === 'test' ? '测试环境' : env === 'local' ? '本地环境' : '未知环境'
  const parts = [`目标：${targetLabel}（${envLabel}）`]
  if (preview?.affectedServices.length) {
    parts.push(`受影响服务：${preview.affectedServices.map((s) => s.name).slice(0, 5).join('、')}`)
  } else if (preview?.target.resourceId) {
    parts.push(`资源对象：${preview.target.resourceId}`)
  } else {
    const meta = WRITE_TOOLS.find((t) => t.name === toolName)
    if (meta?.hint) parts.push(meta.hint)
  }
  return cleanText(parts.join('；'), 280)
}

/**
 * 构建双轨风险评估载荷（Q1 拍板）：
 * 1）零延迟确定性规则 + 135 预演摘要生成（aiSource: 'heuristic_fallback'，诚实标示）；
 * 2）如配置了可选异步只读 AI 润色器，限时 ≤ 3s 尝试补充自然语言说明，失败静默降级；
 * 3）最终风险严格遵循 finalRisk = max(staticRisk, aiRisk)，永不被 AI 降级。
 */
export async function buildApprovalRiskAssessment(input: {
  toolName: string
  title: string
  targetLabel: string
  env?: Environment
  staticDecision: StaticRiskDecision
  preview?: ChangePreviewSummary
  aiRiskHint?: AiApprovalRisk
}): Promise<ApprovalRiskAssessment> {
  const { toolName, title, targetLabel, env, staticDecision, preview } = input
  const baseIntent = cleanText(
    preview?.intentSummary?.trim() || `将在 ${targetLabel} 上执行「${title}」`,
    220
  )

  let aiSource: 'model' | 'heuristic_fallback' = 'heuristic_fallback'
  let aiRisk: AiApprovalRisk = input.aiRiskHint ?? staticDecision.staticRisk
  let intentSummary = baseIntent
  let impactScope = buildImpactScope(toolName, targetLabel, env, preview)
  const reasons = staticDecision.matchedRules.map((item) => cleanText(item.reason, 220))
  const alternatives = [...staticDecision.saferAlternatives]

  if (aiRiskEnricher && !staticDecision.hardBlocked) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const enriched = await Promise.race([
        aiRiskEnricher({
          toolName,
          title: cleanText(title, 120),
          env,
          intentSummary: baseIntent,
          staticRisk: staticDecision.staticRisk
        }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), AI_ENRICH_TIMEOUT_MS)
          timer.unref?.()
        })
      ])
      if (enriched) {
        aiSource = 'model'
        if (enriched.aiRisk) aiRisk = enriched.aiRisk
        if (enriched.intentSummary?.trim()) intentSummary = cleanText(enriched.intentSummary, 220)
        if (enriched.impactScope?.trim()) impactScope = cleanText(enriched.impactScope, 280)
        if (enriched.reasons?.length) {
          for (const reason of enriched.reasons.slice(0, 4)) {
            if (reason.trim()) reasons.push(cleanText(reason, 220))
          }
        }
        if (enriched.saferAlternatives?.length) {
          for (const alt of enriched.saferAlternatives.slice(0, 4)) {
            if (alt.trim()) alternatives.push(cleanText(alt, 220))
          }
        }
      }
    } catch {
      // 可选润色失败静默降级至确定性规则说明，不影响审批主链路
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const finalRisk = maxApprovalRisk(staticDecision.staticRisk, aiRisk)
  const elevatedByStaticRule =
    APPROVAL_RISK_RANK[staticDecision.staticRisk] > APPROVAL_RISK_RANK[aiRisk]

  const precheckSummary = preview
    ? preview.conflicts && preview.conflicts.length > 0
      ? cleanText(`预演完成，存在 ${preview.conflicts.length} 条提醒`, 180)
      : preview.warnings.length > 0
        ? cleanText(`预演完成，存在 ${preview.warnings.length} 条注意事项`, 180)
        : '预演与前置检查已通过，未发现阻断级冲突。'
    : '已完成任务作用域、连接修订与治理策略预检。'

  return {
    staticRisk: staticDecision.staticRisk,
    aiRisk,
    finalRisk,
    elevatedByStaticRule,
    aiSource,
    intentSummary,
    reasons: [...new Set(reasons)].slice(0, 6),
    impactScope,
    precheckSummary,
    rollbackStrategy: defaultRollbackStrategy(staticDecision.reversibility, preview),
    verifyStrategy: defaultVerifyStrategy(preview),
    ...(alternatives.length > 0 ? { saferAlternatives: [...new Set(alternatives)].slice(0, 4) } : {}),
    reversibility: staticDecision.reversibility,
    matchedRules: staticDecision.matchedRules
  }
}
