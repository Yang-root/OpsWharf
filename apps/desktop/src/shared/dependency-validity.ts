import type { Dependency } from './insights'
import type { ConnectionSummary } from './api'

type Target = Pick<ConnectionSummary, 'env'> & { updatedAt?: string }

export function referenceIssue(link: Dependency, targets: Map<string, Target>, now: number) {
  if (link.removedAt) return '已归档'
  const age = now - Date.parse(link.at)
  if (!Number.isFinite(age) || age < 0 || age > 30 * 86400000) return '复核时间无效或已超过 30 天'
  for (const [index, node] of [link.source, link.target].entries()) {
    const target = targets.get(node.connectionId)
    if (!target || target.env !== link.env) return '连接已移除或环境变化'
    if (link.revisions && target.updatedAt !== link.revisions[index]) return '目标修订已变化'
  }
  return ''
}
