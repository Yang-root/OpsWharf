import { describe, expect, it } from 'vitest'
import { parsePersistedSessions } from './session-state'

const valid = {
  version: 1,
  cwd: 'C:\\Users\\test',
  agentSessionId: 'a',
  copilotSessionId: null,
  updatedAt: '2026-11-27T00:00:00.000Z'
}

describe('parsePersistedSessions', () => {
  it('解析有效记录', () => {
    expect(parsePersistedSessions(valid)).toEqual(valid)
  })

  it('版本或 cwd 不合法时返回 null', () => {
    expect(parsePersistedSessions({ ...valid, version: 2 })).toBeNull()
    expect(parsePersistedSessions({ ...valid, cwd: 1 })).toBeNull()
    expect(parsePersistedSessions(null)).toBeNull()
  })

  it('会话 ID 类型不合法时返回 null', () => {
    expect(parsePersistedSessions({ ...valid, agentSessionId: 1 })).toBeNull()
  })

  it('缺少 ID 字段时归一为 null', () => {
    const result = parsePersistedSessions({
      version: 1,
      cwd: 'C:\\Users\\test',
      updatedAt: valid.updatedAt
    })
    expect(result?.agentSessionId).toBeNull()
    expect(result?.copilotSessionId).toBeNull()
  })
})
