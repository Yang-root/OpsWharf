import { describe, expect, it } from 'vitest'
import { classifyApprovalRisk, decidePermission, pickPermissionOption } from './policy'

const options = [
  { optionId: 'a1', name: '允许一次', kind: 'allow_once' },
  { optionId: 'a2', name: '始终允许', kind: 'allow_always' },
  { optionId: 'r1', name: '拒绝', kind: 'reject_once' }
]

describe('decidePermission', () => {
  it('只读类允许', () => {
    expect(decidePermission({ kind: 'read' })).toBe('allow')
    expect(decidePermission({ kind: 'search' })).toBe('allow')
    expect(decidePermission({ kind: 'fetch' })).toBe('allow')
  })

  it('变更类询问', () => {
    expect(decidePermission({ kind: 'edit' })).toBe('ask')
    expect(decidePermission({ kind: 'delete' })).toBe('ask')
    expect(decidePermission({ kind: 'execute' })).toBe('ask')
  })

  it('未知类拒绝', () => {
    expect(decidePermission({ kind: 'unknown' })).toBe('deny')
    expect(decidePermission({})).toBe('deny')
  })
})

describe('classifyApprovalRisk', () => {
  it('只读类为低风险', () => {
    expect(classifyApprovalRisk({ kind: 'read' }, 'prod')).toBe('low')
    expect(classifyApprovalRisk({ kind: 'search' })).toBe('low')
  })

  it('变更类非生产为中风险、生产为高风险', () => {
    expect(classifyApprovalRisk({ kind: 'edit' })).toBe('medium')
    expect(classifyApprovalRisk({ kind: 'edit' }, 'test')).toBe('medium')
    expect(classifyApprovalRisk({ kind: 'delete' }, 'prod')).toBe('high')
    expect(classifyApprovalRisk({ kind: 'execute' }, 'prod')).toBe('high')
  })

  it('未知类型按高风险处理', () => {
    expect(classifyApprovalRisk({ kind: 'unknown' })).toBe('high')
    expect(classifyApprovalRisk({})).toBe('high')
  })
})

describe('pickPermissionOption', () => {
  it('允许优先 allow_once', () => {
    expect(pickPermissionOption(options, 'allow')).toBe('a1')
  })

  it('拒绝选 reject_once', () => {
    expect(pickPermissionOption(options, 'deny')).toBe('r1')
  })

  it('没有匹配选项返回 null', () => {
    expect(pickPermissionOption([options[0]], 'deny')).toBeNull()
  })
})
