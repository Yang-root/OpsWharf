import { describe, expect, it } from 'vitest'
import { parsePortableFile, toPortable } from './connection-io'

const record = {
  id: 'c1',
  name: 'mysql-prod',
  type: 'mysql' as const,
  host: '10.0.0.1',
  port: 3306,
  username: 'reader',
  password: 'secret',
  privateKey: 'PRIVATE',
  database: 'shop',
  env: 'prod' as const,
  group: '订单',
  readonly: true,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01'
}

describe('toPortable', () => {
  it('只导出可移植字段', () => {
    const [item] = toPortable([record])
    expect(item).toEqual({
      name: 'mysql-prod',
      type: 'mysql',
      host: '10.0.0.1',
      port: 3306,
      username: 'reader',
      database: 'shop',
      env: 'prod',
      group: '订单',
      readonly: true
    })
    expect(JSON.stringify(item)).not.toContain('secret')
    expect(JSON.stringify(item)).not.toContain('PRIVATE')
    expect(item).not.toHaveProperty('id')
  })

  it('兼容缺少 group 的旧记录', () => {
    const [item] = toPortable([{ ...record, group: undefined }])
    expect(item.group).toBe('')
  })

  it('支持导出 PostgreSQL 连接', () => {
    const [item] = toPortable([{ ...record, type: 'postgres', port: 5432, database: 'postgres' }])
    expect(item.type).toBe('postgres')
    expect(item.port).toBe(5432)
  })

  it('MongoDB 导出携带不含密码的连接串', () => {
    const [item] = toPortable([
      {
        ...record,
        type: 'mongodb',
        host: '',
        port: 0,
        username: '',
        database: '',
        mongoUri: 'mongodb://user@h:27017/shop',
        readonly: true
      }
    ])
    expect(item.type).toBe('mongodb')
    expect(item.mongoUri).toBe('mongodb://user@h:27017/shop')
    expect(item).not.toHaveProperty('password')
  })

  it('SQLite 导出携带文件路径', () => {
    const [item] = toPortable([
      {
        ...record,
        type: 'sqlite',
        host: '',
        port: 0,
        username: '',
        database: '',
        filePath: 'C:\\data\\shop.db',
        readonly: true
      }
    ])
    expect(item.type).toBe('sqlite')
    expect(item.filePath).toBe('C:\\data\\shop.db')
    expect(item).not.toHaveProperty('password')
  })
})

describe('parsePortableFile', () => {
  it('解析对象格式并丢弃额外字段', () => {
    const result = parsePortableFile({
      version: 1,
      connections: [
        {
          name: 'ssh-a',
          type: 'ssh',
          host: '1.2.3.4',
          port: 22,
          username: 'ops',
          database: '',
          env: 'test',
          group: 'A',
          readonly: false,
          id: 'evil',
          password: 'x',
          privateKey: 'y'
        }
      ]
    })
    expect(result.skipped).toBe(0)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).not.toHaveProperty('id')
    expect(result.items[0]).not.toHaveProperty('password')
    expect(result.items[0]).not.toHaveProperty('privateKey')
    expect(result.items[0].readonly).toBe(true)
  })

  it('接受裸数组并跳过非法条目', () => {
    const result = parsePortableFile([
      { name: 'ok', type: 'redis', host: 'h', port: 6379, username: '', database: '0', env: 'local' },
      { name: 'pg-a', type: 'postgres', host: 'pg', port: 5432, username: 'reader', database: 'postgres', env: 'test', readonly: false },
      { name: '', type: 'mysql', host: 'h', port: 3306, username: 'u', env: 'test' },
      { name: 'bad-port', type: 'mysql', host: 'h', port: 70000, username: 'u', env: 'test' },
      { name: 'bad-type', type: 'ftp', host: 'h', port: 21, username: 'u', env: 'test' },
      { name: 'no-user', type: 'ssh', host: 'h', port: 22, username: '', env: 'test' }
    ])
    expect(result.items).toHaveLength(2)
    expect(result.items[0].name).toBe('ok')
    expect(result.items[0].readonly).toBe(true)
    expect(result.items[1].type).toBe('postgres')
    expect(result.items[1].readonly).toBe(false)
    expect(result.skipped).toBe(4)
  })

  it('SQLite 要求文件路径并强制只读', () => {
    const result = parsePortableFile([
      {
        name: 'local-db',
        type: 'sqlite',
        filePath: 'C:\\data\\shop.db',
        env: 'local',
        group: '',
        readonly: false
      },
      { name: 'no-path', type: 'sqlite', host: 'h', port: 0, env: 'local' }
    ])
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({
      type: 'sqlite',
      filePath: 'C:\\data\\shop.db',
      host: '',
      port: 0,
      readonly: true
    })
    expect(result.skipped).toBe(1)
  })

  it('MongoDB 校验连接串并派生展示字段', () => {
    const result = parsePortableFile([
      {
        name: 'mongo-local',
        type: 'mongodb',
        mongoUri: 'mongodb://user@h1:27018/shop',
        env: 'local',
        group: '',
        readonly: false
      },
      {
        name: 'mongo-bad',
        type: 'mongodb',
        mongoUri: 'mongodb://user:secret@h:27017/shop',
        env: 'local'
      }
    ])
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({
      type: 'mongodb',
      host: 'h1',
      port: 27018,
      username: 'user',
      database: 'shop',
      readonly: true
    })
    expect(result.skipped).toBe(1)
  })

  it('拒绝非对象与非数组格式', () => {
    expect(() => parsePortableFile(null)).toThrow('文件格式不正确')
    expect(() => parsePortableFile({ version: 1 })).toThrow('文件格式不正确')
    expect(() => parsePortableFile('[]')).toThrow('文件格式不正确')
  })
})
