import { describe, expect, it } from 'vitest'
import { DEFAULT_CONTEXT_WARN, parseContextWarnThreshold } from './context-warn'

describe('parseContextWarnThreshold', () => {
  it('解析合法阈值', () => {
    expect(parseContextWarnThreshold('70')).toBe(70)
    expect(parseContextWarnThreshold('80')).toBe(80)
    expect(parseContextWarnThreshold('90')).toBe(90)
  })

  it('off 表示关闭', () => {
    expect(parseContextWarnThreshold('off')).toBeNull()
  })

  it('空值与非法值回落默认阈值', () => {
    expect(parseContextWarnThreshold(null)).toBe(DEFAULT_CONTEXT_WARN)
    expect(parseContextWarnThreshold('')).toBe(DEFAULT_CONTEXT_WARN)
    expect(parseContextWarnThreshold('50')).toBe(DEFAULT_CONTEXT_WARN)
    expect(parseContextWarnThreshold('abc')).toBe(DEFAULT_CONTEXT_WARN)
  })
})
