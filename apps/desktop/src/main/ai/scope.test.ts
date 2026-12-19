import { describe, expect, it } from 'vitest'
import { assertInScope, isInScope, normalizeScope } from './scope'

describe('scope', () => {
  it('缺省不授权，显式内部 null 保持原语义', () => {
    expect(isInScope(normalizeScope(undefined),'any')).toBe(false)
    expect(isInScope(null, 'any')).toBe(true)
  })

  it('空数组表示全部禁止', () => {
    const scope = normalizeScope([])
    expect(scope?.size).toBe(0)
    expect(isInScope(scope, 'c1')).toBe(false)
  })

  it('去空白去重', () => {
    expect([...normalizeScope([' c1 ', 'c1', ''])!]).toEqual(['c1'])
  })

  it('作用域外直接拒绝', () => {
    const scope = normalizeScope(['c1'])
    expect(() => assertInScope(scope, 'c1')).not.toThrow()
    expect(() => assertInScope(scope, 'c2')).toThrow('不在当前任务授权范围内')
  })
})
