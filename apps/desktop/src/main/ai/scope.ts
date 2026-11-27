/** Agent 任务允许访问的连接范围。null 表示不限制。 */

/** 规范化作用域：去空白、去重；undefined 表示不限制，空数组表示全部禁止。 */
export function normalizeScope(ids: readonly string[] | undefined): ReadonlySet<string> | null {
  if (ids === undefined) return null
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
