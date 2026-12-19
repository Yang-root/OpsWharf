export interface PersistedSqlTab {
  id: string
  connectionId: string
  connectionName: string
  title: string
  readonly: boolean
  dialect: 'mysql' | 'postgres' | 'sqlite'
  sql: string
  pinned?: boolean
}

export interface PersistedWorkspace {
  tabs: PersistedSqlTab[]
  activeId: string | null
}

export const TABS_STORAGE_KEY = 'ops-agent:sql-tabs:v1'
export const MAX_PERSISTED_TABS = 20

function isPersistedTab(value: unknown): value is PersistedSqlTab {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    typeof item.connectionId === 'string' &&
    item.connectionId.length > 0 &&
    typeof item.connectionName === 'string' &&
    item.connectionName.length > 0 &&
    typeof item.title === 'string' &&
    item.title.length > 0 &&
    typeof item.readonly === 'boolean' &&
    (item.dialect === 'mysql' || item.dialect === 'postgres' || item.dialect === 'sqlite') &&
    typeof item.sql === 'string' &&
    (item.pinned === undefined || typeof item.pinned === 'boolean')
  )
}

export function parsePersistedWorkspace(raw: string | null): PersistedWorkspace {
  if (!raw) return { tabs: [], activeId: null }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return { tabs: [], activeId: null }
    const source = parsed as Record<string, unknown>
    if (!Array.isArray(source.tabs)) return { tabs: [], activeId: null }

    const tabs = source.tabs.filter(isPersistedTab).slice(0, MAX_PERSISTED_TABS)
    const requested = typeof source.activeId === 'string' ? source.activeId : null
    const activeId =
      requested && tabs.some((tab) => tab.id === requested)
        ? requested
        : (tabs[0]?.id ?? null)

    return { tabs, activeId }
  } catch {
    return { tabs: [], activeId: null }
  }
}

export function serializePersistedWorkspace(
  tabs: readonly PersistedSqlTab[],
  activeId: string | null
): string {
  const limited = tabs.slice(0, MAX_PERSISTED_TABS)
  const active =
    activeId && limited.some((tab) => tab.id === activeId)
      ? activeId
      : (limited[0]?.id ?? null)
  return JSON.stringify({ tabs: limited, activeId: active })
}

export function readPersistedWorkspace(): PersistedWorkspace {
  if (typeof localStorage === 'undefined') return { tabs: [], activeId: null }
  try {
    return parsePersistedWorkspace(localStorage.getItem(TABS_STORAGE_KEY))
  } catch {
    return { tabs: [], activeId: null }
  }
}

export function writePersistedWorkspace(
  tabs: readonly PersistedSqlTab[],
  activeId: string | null
): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(TABS_STORAGE_KEY, serializePersistedWorkspace(tabs, activeId))
  } catch {
    // 存储配额或隐私模式失败时静默降级，不影响当前会话
  }
}
