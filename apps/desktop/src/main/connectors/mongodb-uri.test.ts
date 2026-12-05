import { describe, expect, it } from 'vitest'
import { buildMongoUri, parseMongoUri } from './mongodb-uri'

describe('parseMongoUri', () => {
  it('解析单节点连接串', () => {
    const parsed = parseMongoUri('mongodb://user@127.0.0.1:27018/shop?authSource=admin')
    expect(parsed).toMatchObject({
      scheme: 'mongodb',
      host: '127.0.0.1',
      port: 27018,
      username: 'user',
      database: 'shop'
    })
  })

  it('解析 mongodb+srv 与默认端口', () => {
    const parsed = parseMongoUri('mongodb+srv://user@cluster.example.net/shop')
    expect(parsed.scheme).toBe('mongodb+srv')
    expect(parsed.port).toBe(27017)
    expect(parsed.host).toBe('cluster.example.net')
  })

  it('多节点时取第一个 seed', () => {
    const parsed = parseMongoUri('mongodb://user@h1:27017,h2:27018/shop')
    expect(parsed.host).toBe('h1')
    expect(parsed.port).toBe(27017)
  })

  it('拒绝连接串内嵌密码', () => {
    expect(() => parseMongoUri('mongodb://user:secret@h:27017/shop')).toThrow('不要包含密码')
  })

  it('拒绝错误协议与 srv 端口', () => {
    expect(() => parseMongoUri('http://h:27017')).toThrow('连接串需以')
    expect(() => parseMongoUri('mongodb+srv://user@h:27017/shop')).toThrow('不能指定端口')
  })

  it('拒绝空连接串', () => {
    expect(() => parseMongoUri('')).toThrow('请填写')
  })
})

describe('buildMongoUri', () => {
  it('无密码时原样返回', () => {
    expect(buildMongoUri('mongodb://user@h:27017/shop', null)).toBe('mongodb://user@h:27017/shop')
  })

  it('注入百分号编码后的密码', () => {
    const uri = buildMongoUri('mongodb://user@h:27017/shop?authSource=admin', 'p@ss:word')
    expect(uri).toBe('mongodb://user:p%40ss%3Aword@h:27017/shop?authSource=admin')
  })

  it('连接串没有用户名时拒绝注入密码', () => {
    expect(() => buildMongoUri('mongodb://h:27017/shop', 'secret')).toThrow('用户名')
  })
})
