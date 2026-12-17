import { referenceIssue } from '../../shared/dependency-validity'
import type { ConnectionSummary } from '../../shared/api'
import type { TopologyRoute } from '../../shared/incidents'
import type { Dependency, RelationGroup } from '../../shared/insights'

type Target = Pick<ConnectionSummary, 'id' | 'name' | 'env'> & { updatedAt?: string }

// 仅供工作台浏览。任何实际采集仍须重新解析原拓扑与当前任务授权。
export function relationGroups(connections: Target[], links: Dependency[], routes: TopologyRoute[],
  connectionId?: string, now = Date.now()): RelationGroup[] {
  const targets = new Map(connections.map(c => [c.id, c]))
  const groups = new Map<string, RelationGroup>()
  const selected = connectionId ? targets.get(connectionId) : undefined
  if (connectionId !== undefined && !selected) return []
  function push(env: string, fromId: string, toId: string, entry: RelationGroup['entries'][number]) {
    if (selected && (selected.env !== env || ![fromId, toId].includes(selected.id))) return
    const label = (id: string) => {
      const target = targets.get(id)
      return target?.env === env ? target.name + ' · ' + id.slice(-6) : '失效连接'
    }
    const key = JSON.stringify([env, fromId, toId])
    const group: RelationGroup = groups.get(key) ?? {
      key, env, from: label(fromId), to: toId ? label(toId) : '本机服务', entries: []
    }
    group.entries.push(entry)
    groups.set(key, group)
  }
  for (const route of routes) {
    const host = targets.get(route.connectionId)
    const ids = [route.databaseId, route.redisId].filter((id): id is string => !!id)
    for (const id of ids.length ? ids : ['']) {
      const sameEnv = !!host && (!id || targets.get(id)?.env === host.env)
      const issue = !sameEnv ? '目标不可用或环境变化' : route.valid ? '' : route.issue || '关系已失效'
      push(host?.env ?? '未知', route.connectionId, id, {
        id: route.id, source: 'topology', revision: route.revision, reviewedAt: route.reviewedAt,
        description: [route.name, route.project, route.service].filter(Boolean).join(' / '),
        issue, agentEligible: !issue && route.allowAgent
      })
    }
  }
  for (const link of links) {
    if (link.removedAt) continue
    push(link.env, link.source.connectionId, link.target.connectionId, {
      id: link.id, source: 'reference', description: link.source.name + ' → ' + link.target.name,
      reviewedAt: link.at, revision: link.revisions?.join(' / '), agentEligible: false,
      issue: referenceIssue(link, targets, now)
    })
  }
  return [...groups.values()]
}
