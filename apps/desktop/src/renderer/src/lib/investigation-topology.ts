import type { TopologyState } from '@shared/incidents'

/** 只预选当前主机上唯一有效的服务。失效或读取失败时必须显式选择手动模式。 */
export function topologySelection(state: TopologyState | null | undefined, connectionId: string, choice?: string) {
  const onHost = state?.routes.filter(route => route.connectionId === connectionId) ?? []
  const routes = onHost.filter(route => route.valid)
  const invalidCount = onHost.length - routes.length
  const unavailable = state === null || (invalidCount > 0 && !routes.length)
  const selected = choice ?? (unavailable || routes.length > 1 ? 'choose' : routes[0]?.id ?? '')
  const route = routes.find(r => r.id === selected)
  return { routes, invalidCount, unavailable, selected, route, needsChoice: !!selected && !route }
}
