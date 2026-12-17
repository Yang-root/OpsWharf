import type { AgentTaskScope, ConnectionSummary } from '@shared/api'

type Target = AgentTaskScope['targets'][number]
type Connection = Pick<ConnectionSummary, 'id' | 'updatedAt' | 'name' | 'env' | 'type'>

export function targetSelected(targets: Target[], item: Connection) {
  return targets.some(t => t.id === item.id && t.updatedAt === item.updatedAt)
}

export function selectTarget(targets: Target[], { id, updatedAt }: Connection, checked: boolean) {
  const others = targets.filter(t => t.id !== id)
  return checked ? [...others, { id, updatedAt }] : others
}

export function resolveTargets(targets: Target[], items: Connection[]) {
  return targets.map(target => {
    const item = items.find(c => c.id === target.id)
    const valid = item?.updatedAt === target.updatedAt
    return { id: target.id, valid, label: item ? item.name + ' · ' + item.env + ' · ' + item.type : '连接不可用' }
  })
}

export function attachmentKey(mode: 'agent' | 'copilot', epoch: number, connectionId?: string) {
  return mode + ':' + (mode === 'agent' ? epoch : connectionId ?? 'none')
}
