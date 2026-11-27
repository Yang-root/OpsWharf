export interface PersistedAiSessions {
  version: 1
  cwd: string
  agentSessionId: string | null
  copilotSessionId: string | null
  updatedAt: string
}

export function parsePersistedSessions(value: unknown): PersistedAiSessions | null {
  if (!value || typeof value !== 'object') return null
  const data = value as Record<string, unknown>
  if (data.version !== 1 || typeof data.cwd !== 'string') return null
  if (data.agentSessionId != null && typeof data.agentSessionId !== 'string') return null
  if (data.copilotSessionId != null && typeof data.copilotSessionId !== 'string') return null
  return {
    version: 1,
    cwd: data.cwd,
    agentSessionId: (data.agentSessionId as string | null) ?? null,
    copilotSessionId: (data.copilotSessionId as string | null) ?? null,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date(0).toISOString()
  }
}
