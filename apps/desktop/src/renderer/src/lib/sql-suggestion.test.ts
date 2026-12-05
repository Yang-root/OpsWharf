import { describe, expect, it } from 'vitest'
import {
  diffLines,
  extractSqlSuggestion,
  isExplainIntent,
  isReadOnlySuggestion,
  stripSqlSuggestion
} from './sql-suggestion'

describe('extractSqlSuggestion', () => {
  it('取最后一个 sql 代码块', () => {
    const text = '先这样：\n```sql\nSELECT 1;\n```\n再这样：\n```sql\nSELECT 2;\n```'
    expect(extractSqlSuggestion(text)).toEqual({ sql: 'SELECT 2;' })
  })

  it('没有 sql 代码块时返回 null', () => {
    expect(extractSqlSuggestion('信息不足，请补充表结构')).toBeNull()
    expect(extractSqlSuggestion('```\nSELECT 1;\n```')).toBeNull()
  })
})

describe('stripSqlSuggestion', () => {
  it('移除最后一个 sql 代码块并保留正文', () => {
    const text = '共 12 条。\n```sql\nSELECT 1;\n```\n结果见工作区。'
    expect(stripSqlSuggestion(text)).toBe('共 12 条。\n\n结果见工作区。')
  })

  it('没有 sql 代码块时原样返回', () => {
    expect(stripSqlSuggestion('  已返回结果  ')).toBe('已返回结果')
  })
})

describe('isReadOnlySuggestion', () => {
  it('允许单条只读查询', () => {
    expect(isReadOnlySuggestion('SELECT * FROM users;')).toBe(true)
    expect(isReadOnlySuggestion('-- 注释\nSHOW TABLES')).toBe(true)
    expect(isReadOnlySuggestion('WITH t AS (SELECT 1) SELECT * FROM t')).toBe(true)
  })

  it('拒绝写语句、多语句与导出/加锁语句', () => {
    expect(isReadOnlySuggestion('UPDATE users SET name = 1')).toBe(false)
    expect(isReadOnlySuggestion('SELECT 1; DELETE FROM users')).toBe(false)
    expect(isReadOnlySuggestion("SELECT * FROM users INTO OUTFILE '/tmp/a'")).toBe(false)
    expect(isReadOnlySuggestion('SELECT * FROM users FOR UPDATE')).toBe(false)
  })
})

describe('isExplainIntent', () => {
  it('识别解释与优化意图', () => {
    expect(isExplainIntent('解释一下这条 SQL')).toBe(true)
    expect(isExplainIntent('帮我优化这个查询')).toBe(true)
    expect(isExplainIntent('查询最近 10 条订单')).toBe(false)
  })
})

describe('diffLines', () => {
  it('标记新增、删除与未变行', () => {
    expect(diffLines('SELECT 1;\nSELECT 2;', 'SELECT 1;\nSELECT 3;')).toEqual([
      { kind: 'same', text: 'SELECT 1;' },
      { kind: 'remove', text: 'SELECT 2;' },
      { kind: 'add', text: 'SELECT 3;' }
    ])
  })

  it('空编辑器时全部为新增', () => {
    expect(diffLines('', 'SELECT 1;')).toEqual([{ kind: 'add', text: 'SELECT 1;' }])
  })
})
