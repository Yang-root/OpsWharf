import { describe, expect, it } from 'vitest'
import { diffLines, extractSqlSuggestion } from './sql-suggestion'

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
