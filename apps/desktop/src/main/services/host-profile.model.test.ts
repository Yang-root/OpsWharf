import { describe, expect, it } from 'vitest'
import type { HostProfileData } from '../../shared/api'
import {
  buildHostProfilePortMappings,
  filterHostProfile,
  findInHostProfile,
  normalizeHostProfile,
  validateHostProfileFindInput,
  validateHostProfileInput
} from './host-profile.model'

describe('136 主机画像模型：入参校验、归一化与关联查找', () => {
  it('校验画像入参：拒绝未知字段、空/重复维度和非法 refresh，允许内部 expectedRevision', () => {
    expect(validateHostProfileInput({ connectionId: ' host-1 ' })).toEqual({
      connectionId: 'host-1',
      sections: [
        'system',
        'compute',
        'storage',
        'network',
        'services',
        'containers',
        'databases',
        'scheduled',
        'certificates',
        'apps'
      ],
      refresh: false
    })
    expect(
      validateHostProfileInput({
        connectionId: 'host-1',
        sections: ['system', 'network'],
        refresh: true,
        expectedRevision: 'rev-1'
      })
    ).toMatchObject({ sections: ['system', 'network'], refresh: true, expectedRevision: 'rev-1' })
    expect(() => validateHostProfileInput({ connectionId: '' })).toThrow(/有效的 SSH 连接/)
    expect(() => validateHostProfileInput({ connectionId: 'host-1', sections: [] })).toThrow(/非空/)
    expect(() =>
      validateHostProfileInput({ connectionId: 'host-1', sections: ['system', 'system'] })
    ).toThrow(/重复/)
    expect(() =>
      validateHostProfileInput({ connectionId: 'host-1', sections: ['gpu'] })
    ).toThrow(/不支持的画像维度/)
    expect(() =>
      validateHostProfileInput({ connectionId: 'host-1', refresh: 'yes' })
    ).toThrow(/refresh/)
    expect(() =>
      validateHostProfileInput({ connectionId: 'host-1', unknown: 1 })
    ).toThrow(/不支持的字段/)
  })

  it('校验查找入参：端口范围、文本长度、未知字段与类型', () => {
    expect(
      validateHostProfileFindInput({
        connectionId: 'host-1',
        port: 8080,
        service: ' nginx ',
        application: 'shop',
        text: 'nginx',
        refresh: false,
        expectedRevision: 'rev-1'
      })
    ).toEqual({
      connectionId: 'host-1',
      port: 8080,
      service: 'nginx',
      application: 'shop',
      text: 'nginx',
      refresh: false,
      expectedRevision: 'rev-1'
    })
    expect(() => validateHostProfileFindInput({ connectionId: 'host-1', port: 0 })).toThrow(/1–65535/)
    expect(() => validateHostProfileFindInput({ connectionId: 'host-1', port: 70000 })).toThrow(/1–65535/)
    expect(() => validateHostProfileFindInput({ connectionId: 'host-1', text: 'x'.repeat(65) })).toThrow(/64/)
    expect(() => validateHostProfileFindInput({ connectionId: 'host-1', service: '  ' })).toThrow(/不能为空/)
    expect(() => validateHostProfileFindInput({ connectionId: 'host-1', refresh: 'yes' })).toThrow(/refresh/)
    expect(() => validateHostProfileFindInput({ connectionId: 'host-1', foo: 'bar' })).toThrow(/不支持/)
  })

  it('归一化画像：白名单字段、敏感信息脱敏、控制字符清理、数值与容量限制', () => {
    const raw = normalizeHostProfile({
      data: {
        system: {
          hostname: 'prod-db\u0007',
          osName: 'Ubuntu 24.04',
          packageManagers: ['apt-get', 'apt-get', 'apt-get', 'apt-get', 'apt-get', 'apt-get', 'apt-get', 'apt-get', 'apt-get', 'apt-get', 'dnf'],
          extraField: 'should-not-leak'
        },
        compute: {
          cores: 8,
          loadAverage: [0.2, 0.4, 'bad'],
          memory: { totalBytes: 1000, availableBytes: 400 },
          gpu: {
            available: false,
            reason: '未安装 nvidia-smi password=topsecret',
            items: []
          }
        },
        network: {
          listeners: [
            { protocol: 'tcp', address: '0.0.0.0', port: 8080, process: 'nginx', pid: 12 },
            { protocol: 'tcp', address: '0.0.0.0', port: 70000, process: 'bad', pid: 13 }
          ],
          totalListenerCount: 2
        },
        scheduled: {
          cron: [
            {
              source: '/etc/crontab',
              user: 'root',
              schedule: '0 2 * * *',
              command: 'curl https://user:pa55@example.com/x?token=secret123'
            }
          ],
          timers: [],
          totalCount: 1
        },
        apps: {
          roots: ['/opt'],
          items: Array.from({ length: 35 }, (_, index) => ({
            name: `app-${index}`,
            path: `/opt/app-${index}`,
            kind: 'node',
            markers: ['package.json']
          })),
          totalCount: 35
        }
      },
      warnings: ['GPU password=abc123', 'x'.repeat(250)],
      truncated: true
    })
    expect(raw.truncated).toBe(true)
    expect(raw.warnings.length).toBe(2)
    expect(raw.warnings[0]).not.toContain('abc123')
    expect(raw.warnings[0]).toContain('[已脱敏]')
    expect(raw.warnings[1].length).toBeLessThanOrEqual(180)
    expect(raw.data.system?.hostname).toBe('prod-db')
    expect(raw.data.system?.packageManagers.length).toBe(10)
    expect((raw.data.system as unknown as Record<string, unknown>).extraField).toBeUndefined()
    expect(raw.data.compute?.cores).toBe(8)
    expect(raw.data.compute?.loadAverage).toEqual([0.2, 0.4])
    expect(raw.data.compute?.memory.usedPercent).toBe(60)
    expect(raw.data.compute?.gpu.reason).not.toContain('topsecret')
    expect(raw.data.network?.listeners).toHaveLength(1)
    expect(raw.data.scheduled?.cron[0]?.command).not.toContain('pa55')
    expect(raw.data.scheduled?.cron[0]?.command).not.toContain('secret123')
    expect(raw.data.apps?.items).toHaveLength(30)
  })

  it('按维度过滤并推导端口→进程→服务→容器→数据库关联', () => {
    const profile: HostProfileData = {
      system: {
        hostname: 'web-1',
        osName: 'Debian',
        osId: 'debian',
        osVersion: '12',
        kernel: '6.1',
        arch: 'x86_64',
        uptimeSec: 100,
        timezone: 'UTC',
        shell: '/bin/bash',
        packageManagers: ['apt-get'],
        initSystem: 'systemd'
      },
      network: {
        interfaces: [],
        listeners: [
          { protocol: 'tcp', address: '0.0.0.0', port: 8080, process: 'nginx', pid: 12 },
          { protocol: 'tcp', address: '127.0.0.1', port: 6379, process: 'redis-server', pid: 34 }
        ],
        totalListenerCount: 2
      },
      services: {
        available: true,
        items: [
          { unit: 'nginx.service', load: 'loaded', active: 'active', sub: 'running', description: 'Nginx' },
          { unit: 'redis.service', load: 'loaded', active: 'active', sub: 'running', description: 'Redis' }
        ],
        totalCount: 2,
        reason: ''
      },
      containers: {
        available: true,
        items: [
          { name: 'web', image: 'nginx:1.27', status: 'Up 2 days', ports: '0.0.0.0:8080->80/tcp' }
        ],
        totalCount: 1,
        reason: ''
      },
      databases: {
        items: [
          {
            engine: 'redis',
            source: 'listener',
            name: 'redis-server',
            port: 6379,
            process: 'redis-server',
            container: '',
            service: ''
          }
        ],
        totalCount: 1
      },
      apps: {
        roots: ['/opt'],
        items: [{ name: 'shop', path: '/opt/shop', kind: 'node', markers: ['package.json'] }],
        totalCount: 1
      }
    }
    expect(Object.keys(filterHostProfile(profile, ['system', 'network']))).toEqual(['system', 'network'])
    const mappings = buildHostProfilePortMappings(profile)
    expect(mappings.map((item) => item.port)).toEqual([6379, 8080])
    const web = mappings.find((item) => item.port === 8080)!
    expect(web).toMatchObject({
      process: 'nginx',
      pid: 12,
      service: 'nginx.service',
      container: 'web'
    })
    expect(mappings.find((item) => item.port === 6379)?.database).toBe('redis')

    const byPort = findInHostProfile(profile, { port: 8080 })
    expect(byPort.matches.ports).toHaveLength(1)
    expect(byPort.matches.services.map((item) => item.unit)).toEqual(['nginx.service'])
    expect(byPort.matches.containers.map((item) => item.name)).toEqual(['web'])
    expect(byPort.summary).toContain('端口映射 1 个')

    const byApp = findInHostProfile(profile, { application: 'shop' })
    expect(byApp.matches.applications.map((item) => item.name)).toEqual(['shop'])

    const byText = findInHostProfile(profile, { text: 'redis' })
    expect(byText.matches.ports.map((item) => item.port)).toEqual([6379])
    expect(byText.matches.databases.map((item) => item.engine)).toEqual(['redis'])

    const none = findInHostProfile(profile, { port: 9999 })
    expect(none.totalMatches).toBe(0)
    expect(none.summary).toContain('未找到匹配项')
  })
})
