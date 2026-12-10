import type { AiExpertRole } from '../../shared/api'

export const AI_EXPERT_ROLES: readonly AiExpertRole[] = [
  'general',
  'dba',
  'host',
  'inspection'
]

export const EXPERT_ROLE_LABEL: Record<AiExpertRole, string> = {
  general: '通用',
  dba: 'DBA 专家',
  host: '主机专家',
  inspection: '巡检专家'
}

const ROLE_GUIDES: Record<Exclude<AiExpertRole, 'general'>, string[]> = {
  dba: [
    '优先使用只读查询、EXPLAIN、SQL 优化与 MySQL / PostgreSQL 诊断剧本。',
    '关注慢查询、索引、锁等待、连接数与执行计划；先给原因，再给可验证的只读 SQL。',
    '不执行写操作；需要变更时说明方案，由用户自行决定。',
    '结果只概述关键指标，不罗列数据行。',
    '需要并行取证时可使用 ops_collaborate。'
  ],
  host: [
    '优先使用 SSH 指标、目录查看、日志与 SSH 诊断剧本。',
    '关注负载、CPU、内存、磁盘、网络与进程；先给异常证据，再给处理建议。',
    '可使用受控脚本执行（ops_ssh_run_script），但必须由用户明确要求并通过审批；仅限 home 内非特权执行，不写系统目录、不使用 sudo。',
    '不执行未经审批的任意命令或写操作。',
    '结果只概述关键指标，不罗列日志原文。',
    '需要并行取证时可使用 ops_collaborate。'
  ],
  inspection: [
    '优先使用任务历史、诊断剧本与主机 / 数据库指标。',
    '关注失败任务、失败连接、重复失败与变化趋势；输出按「结论 / 证据 / 待办」组织。',
    '不触发任务、不补跑、不修改任何记录。',
    '结果只概述状态与失败连接，不罗列全部记录。'
  ]
}

/** 未知角色回退通用，避免旧渲染层或非法值导致 Prompt 异常。 */
export function normalizeExpertRole(value: unknown): AiExpertRole {
  return typeof value === 'string' && (AI_EXPERT_ROLES as readonly string[]).includes(value)
    ? (value as AiExpertRole)
    : 'general'
}

/**
 * 在用户请求前拼接固定角色段。
 * 角色只影响提示词，不改变工具集、scope 与审批；通用角色保持原始文本。
 */
export function composeRolePrompt(role: unknown, text: string): string {
  const normalized = normalizeExpertRole(role)
  if (normalized === 'general') return text
  return [
    `## 当前角色：${EXPERT_ROLE_LABEL[normalized]}`,
    ...ROLE_GUIDES[normalized].map((line) => `- ${line}`),
    '',
    '## 用户请求',
    text
  ].join('\n')
}
