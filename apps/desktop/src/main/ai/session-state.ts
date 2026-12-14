export interface PersistedAiSessions {
  version: 1
  cwd: string
  agentSessionId: string | null
  copilotSessionId: string | null
  /** Agent 工具集指纹；工具变化时不再恢复旧会话，避免模型看不到新工具 */
  agentToolsHash?: string
  /** 会话创建时的模型指纹 `<provider>/<model>`；模型或提供商变化时新建会话 */
  modelKey?: string
  updatedAt: string
}

export function parsePersistedSessions(value: unknown): PersistedAiSessions | null {
  if (!value || typeof value !== 'object') return null
  const data = value as Record<string, unknown>
  if (data.version !== 1 || typeof data.cwd !== 'string') return null
  if (data.agentSessionId != null && typeof data.agentSessionId !== 'string') return null
  if (data.copilotSessionId != null && typeof data.copilotSessionId !== 'string') return null
  if (data.agentToolsHash != null && typeof data.agentToolsHash !== 'string') return null
  if (data.modelKey != null && typeof data.modelKey !== 'string') return null
  return {
    version: 1,
    cwd: data.cwd,
    agentSessionId: (data.agentSessionId as string | null) ?? null,
    copilotSessionId: (data.copilotSessionId as string | null) ?? null,
    agentToolsHash: (data.agentToolsHash as string | undefined) ?? undefined,
    modelKey: (data.modelKey as string | undefined) ?? undefined,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date(0).toISOString()
  }
}
