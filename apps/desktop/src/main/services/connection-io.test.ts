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
    expect(result.items[0].readonly).toBe(false)
  })

  it('接受裸数组并跳过非法条目', () => {
    const result = parsePortableFile([
      { name: 'ok', type: 'redis', host: 'h', port: 6379, username: '', database: '0', env: 'local' },
      { name: '', type: 'mysql', host: 'h', port: 3306, username: 'u', env: 'test' },
      { name: 'bad-port', type: 'mysql', host: 'h', port: 70000, username: 'u', env: 'test' },
      { name: 'bad-type', type: 'ftp', host: 'h', port: 21, username: 'u', env: 'test' },
      { name: 'no-user', type: 'ssh', host: 'h', port: 22, username: '', env: 'test' }
    ])
    expect(result.items).toHaveLength(1)
    expect(result.items[0].name).toBe('ok')
    expect(result.items[0].readonly).toBe(true)
    expect(result.skipped).toBe(4)
  })

  it('拒绝非对象与非数组格式', () => {
    expect(() => parsePortableFile(null)).toThrow('文件格式不正确')
    expect(() => parsePortableFile({ version: 1 })).toThrow('文件格式不正确')
    expect(() => parsePortableFile('[]')).toThrow('文件格式不正确')
  })
})
