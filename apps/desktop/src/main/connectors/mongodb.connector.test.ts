import { BSON } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { buildMongoResult, mongoColumns, normalizeMongoValue } from './mongodb.connector'

describe('normalizeMongoValue', () => {
  it('处理常见 BSON 类型', () => {
    expect(normalizeMongoValue(null)).toBeNull()
    expect(normalizeMongoValue('ok')).toBe('ok')
    expect(normalizeMongoValue(true)).toBe(true)
    expect(normalizeMongoValue(new Date('2026-01-01T00:00:00.000Z'))).toBe(
      '2026-01-01T00:00:00.000Z'
    )
    expect(normalizeMongoValue(new BSON.ObjectId('507f1f77bcf86cd799439011'))).toBe(
      '507f1f77bcf86cd799439011'
    )
    expect(normalizeMongoValue(BSON.Long.fromString('9007199254740993'))).toBe(
      '9007199254740993'
    )
    expect(normalizeMongoValue(BSON.Decimal128.fromString('12.34'))).toBe('12.34')
    expect(normalizeMongoValue(new BSON.Binary(Buffer.from([1, 2])))).toBe('0x0102')
  })

  it('嵌套对象使用 EJSON 字符串', () => {
    const text = normalizeMongoValue({ id: new BSON.ObjectId('507f1f77bcf86cd799439011') })
    expect(text).toContain('$oid')
  })
})

describe('mongoColumns', () => {
  it('取顶层字段并集且 _id 优先', () => {
    const columns = mongoColumns([{ name: 'a', _id: 1 }, { age: 2, name: 'b' }])
    expect(columns).toEqual(['_id', 'name', 'age'])
  })

  it('最多 50 列', () => {
    const doc: Record<string, unknown> = {}
    for (let index = 0; index < 60; index += 1) doc[`f${index}`] = index
    expect(mongoColumns([doc])).toHaveLength(50)
  })
})

describe('buildMongoResult', () => {
  it('构造表格与 EJSON 文本', () => {
    const result = buildMongoResult(
      [{ _id: new BSON.ObjectId('507f1f77bcf86cd799439011'), name: 'alice' }],
      false,
      12
    )
    expect(result.columns).toEqual(['_id', 'name'])
    expect(result.rows[0]).toEqual(['507f1f77bcf86cd799439011', 'alice'])
    expect(result.rowCount).toBe(1)
    expect(result.truncated).toBe(false)
    expect(result.json).toContain('$oid')
  })

  it('保留截断标记', () => {
    const result = buildMongoResult([{ a: 1 }], true, 1)
    expect(result.truncated).toBe(true)
  })
})
