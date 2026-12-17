import { expect, it } from 'vitest'
import type { QueryResult } from '../../../shared/api'
import { createQueryArtifacts } from './query-artifacts'

it('引用第一次查询，不回落到最新结果，不能跨目标或修订复用', () => {
  const results = createQueryArtifacts()
  const first = results.save('a', '1', 'SELECT 1', {rowCount: 1} as QueryResult)
  results.save('a', '1', 'SELECT 2', {rowCount: 2} as QueryResult)
  expect(results.read(first, 'a', '1').sql).toBe('SELECT 1')
  expect(() => results.read(first, 'b', '1')).toThrow()
  expect(() => results.read(first, 'a', '2')).toThrow()
  for (let i = 0; i < 7; i++) results.save('a', '1', 'SELECT 3', {} as QueryResult)
  expect(() => results.read(first, 'a', '1')).toThrow()
})
