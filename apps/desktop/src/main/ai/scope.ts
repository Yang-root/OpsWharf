/** Agent 任务允许访问的连接范围。null 表示不限制。 */

/** 未选择任务目标时禁止访问连接；仅内部显式 null 表示不限制。 */
export function normalizeScope(ids: readonly string[] = []): ReadonlySet<string> {
  const values = ids
    .filter((id): id is string => typeof id === 'string')
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
  return new Set(values)
}

export function isInScope(scope: ReadonlySet<string> | null, connectionId: string): boolean {
  return scope === null || scope.has(connectionId)
}

/** 作用域外直接拒绝，错误信息不包含连接凭据。 */
export function assertInScope(scope: ReadonlySet<string> | null, connectionId: string): void {
  if (!isInScope(scope, connectionId)) {
    throw new Error(`连接 ${connectionId} 不在当前任务授权范围内，已拒绝`)
  }
}
