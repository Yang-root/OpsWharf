import { describe, expect, it } from 'vitest'
import {
  asMongoObject,
  asMongoPipeline,
  assertMongoField,
  assertMongoLimit,
  assertMongoName,
  parseMongoJsonText
} from './mongodb-guard'

describe('parseMongoJsonText', () => {
  it('空文本按空对象处理', () => {
    expect(parseMongoJsonText('  ', 'filter')).toEqual({})
  })

  it('拒绝非法 JSON', () => {
    expect(() => parseMongoJsonText('{', 'filter')).toThrow('不是合法 JSON')
  })

  it('拒绝过深嵌套', () => {
    let text = '{}'
    for (let index = 0; index < 22; index += 1) {
      text = `{"a":${text}}`
    }
    expect(() => parseMongoJsonText(text, 'filter')).toThrow('嵌套层级过深')
  })
})

describe('asMongoObject', () => {
  it('允许普通过滤条件', () => {
    expect(asMongoObject({ status: 'ok', age: { $gt: 18 } }, 'filter')).toEqual({
      status: 'ok',
      age: { $gt: 18 }
    })
  })

  it('递归拒绝 $where / $function / $accumulator', () => {
    expect(() =>
      asMongoObject({ $and: [{ $where: 'this.age > 18' }] }, 'filter')
    ).toThrow('$where')
    expect(() =>
      asMongoObject({ $expr: { $function: { body: 'function(){}' } } }, 'filter')
    ).toThrow('$function')
    expect(() => asMongoObject({ $accumulator: {} }, 'filter')).toThrow('$accumulator')
  })

  it('拒绝数组与非对象', () => {
    expect(() => asMongoObject([], 'filter')).toThrow('必须是 JSON 对象')
    expect(() => asMongoObject('x', 'filter')).toThrow('必须是 JSON 对象')
  })

  it('拒绝超过 256 KB 的对象', () => {
    const filter = { big: 'x'.repeat(256 * 1024) }
    expect(() => asMongoObject(filter, 'filter')).toThrow('超过 256 KB')
  })
})

describe('asMongoPipeline', () => {
  it('允许只读管道', () => {
    const pipeline = [{ $match: { status: 'ok' } }, { $limit: 10 }]
    expect(asMongoPipeline(pipeline)).toEqual(pipeline)
  })

  it('拒绝 $out / $merge', () => {
    expect(() => asMongoPipeline([{ $out: 'backup' }])).toThrow('$out')
    expect(() => asMongoPipeline([{ $merge: { into: 'backup' } }])).toThrow('$merge')
  })

  it('拒绝嵌套的 $function 与多键阶段', () => {
    expect(() =>
      asMongoPipeline([{ $project: { total: { $function: { body: 'function(){}' } } } }])
    ).toThrow('$function')
    expect(() => asMongoPipeline([{ $match: {}, $limit: 1 }])).toThrow('只能包含一个')
  })

  it('拒绝非数组与超长管道', () => {
    expect(() => asMongoPipeline({})).toThrow('必须是 JSON 数组')
    const pipeline = Array.from({ length: 31 }, () => ({ $match: {} }))
    expect(() => asMongoPipeline(pipeline)).toThrow('阶段过多')
  })

  it('拒绝超过 256 KB 的管道', () => {
    const pipeline = [{ $match: { big: 'x'.repeat(256 * 1024) } }]
    expect(() => asMongoPipeline(pipeline)).toThrow('超过 256 KB')
  })
})

describe('名称与 limit 校验', () => {
  it('数据库 / 集合名基础校验', () => {
    expect(assertMongoName(' shop ', '数据库')).toBe('shop')
    expect(() => assertMongoName('', '数据库')).toThrow('请填写')
    expect(() => assertMongoName('a/b', '集合')).toThrow('非法字符')
  })

  it('distinct 字段拒绝 $ 开头', () => {
    expect(assertMongoField('user.name')).toBe('user.name')
    expect(() => assertMongoField('$where')).toThrow('格式不正确')
  })

  it('limit 默认 200 且不超过 2000', () => {
    expect(assertMongoLimit(undefined)).toBe(200)
    expect(assertMongoLimit(50)).toBe(50)
    expect(assertMongoLimit(9999)).toBe(2000)
    expect(() => assertMongoLimit(0)).toThrow('正整数')
  })
})
