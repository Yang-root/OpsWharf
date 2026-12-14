import { expect, it } from 'vitest'
import { pickContext, requestedPages } from './attachment-context'

it('只读指定的 PDF 页，越界时不拿首页替代', () => {
  const pdf = '【第 1 页】\nfirst\n【第 2 页】\nsecond'
  expect(pickContext(pdf, '第2页', true, 900).text).not.toContain('first')
  expect(pickContext(pdf, '第3页', true, 900).text).toContain('不在')
  expect(requestedPages('第 3-5 页、第4页')).toEqual([3,4,5])
  expect(() => requestedPages('第1至100页')).toThrow()
})

it('长日志可检索末尾，报告只读片段', () => {
  const result = pickContext('a\n'.repeat(10000) + 'OOMKilled', 'OOMKilled', false, 2500)
  expect(result.text).toContain('OOMKilled')
  expect(result.detail).toContain('片段')
})
