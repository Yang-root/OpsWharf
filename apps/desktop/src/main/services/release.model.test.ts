import { describe, expect, it } from 'vitest'
import type { ReleaseApplicationInput, ReleaseFreezeWindow } from '../../shared/api'
import {
  assertArtifactEnvKey,
  assertImageTag,
  assertPromotionDirection,
  assertReleaseEnvironment,
  findActiveFreezeWindow,
  matchFreezeWindow,
  mergeImageTag,
  validateFreezeWindow,
  validateReleaseApplication
} from './release.model'

function input(overrides: Partial<ReleaseApplicationInput> = {}): ReleaseApplicationInput {
  return {
    name: '订单服务',
    description: '订单 API',
    env: 'test',
    connectionId: 'conn-ssh-1',
    project: 'order-service',
    composeContent: 'services:\n  app:\n    image: nginx:${IMAGE_TAG}\n',
    envVars: [{ key: 'SPRING_PROFILES_ACTIVE', value: 'test' }],
    health: { type: 'compose', windowMs: 60_000, intervalMs: 3_000 },
    artifactEnvKey: 'IMAGE_TAG',
    autoRollback: false,
    webhookProd: false,
    ...overrides
  }
}

describe('发布应用参数校验', () => {
  it('环境只允许 local / test / prod', () => {
    expect(assertReleaseEnvironment('local')).toBe('local')
    expect(assertReleaseEnvironment('test')).toBe('test')
    expect(assertReleaseEnvironment('prod')).toBe('prod')
    expect(() => assertReleaseEnvironment('dev')).toThrow('环境必须是 local / test / prod')
  })

  it('制品变量默认 IMAGE_TAG，非法键名拒绝', () => {
    expect(assertArtifactEnvKey(undefined)).toBe('IMAGE_TAG')
    expect(assertArtifactEnvKey('  TAG  ')).toBe('TAG')
    expect(() => assertArtifactEnvKey('image-tag')).toThrow('制品环境变量名无效')
  })

  it('镜像 tag 拒绝空白与非法字符', () => {
    expect(assertImageTag(' v1.2.3 ')).toBe('v1.2.3')
    expect(() => assertImageTag('')).toThrow('镜像 tag 无效')
    expect(() => assertImageTag('v1/2')).toThrow('镜像 tag 无效')
    expect(() => assertImageTag('v1 2')).toThrow('镜像 tag 无效')
  })

  it('合法输入去空白并保留可选 id', () => {
    const valid = validateReleaseApplication(
      input({ id: ' app-1 ', name: ' 订单服务 ', project: 'order-service' })
    )
    expect(valid).toMatchObject({
      id: 'app-1',
      name: '订单服务',
      project: 'order-service',
      artifactEnvKey: 'IMAGE_TAG'
    })
    expect(valid.description).toBe('订单 API')
  })

  it('名称、连接与 Compose 内容缺失时拒绝', () => {
    expect(() => validateReleaseApplication(input({ name: '  ' }))).toThrow('应用名称')
    expect(() => validateReleaseApplication(input({ connectionId: '' }))).toThrow('连接 ID')
    expect(() => validateReleaseApplication(input({ composeContent: ' ' }))).toThrow(
      'Compose 内容不能为空'
    )
  })

  it('项目名与健康检查复用部署校验', () => {
    expect(() => validateReleaseApplication(input({ project: 'Order' }))).toThrow('项目名')
    expect(() =>
      validateReleaseApplication(
        input({ health: { type: 'http', windowMs: 60_000, intervalMs: 3_000 } })
      )
    ).toThrow('HTTP 健康检查必须填写 URL')
  })
})

describe('镜像 tag 注入', () => {
  it('替换同名键并追加新值，不修改其他变量', () => {
    const merged = mergeImageTag(
      [
        { key: 'IMAGE_TAG', value: 'old' },
        { key: 'SPRING_PROFILES_ACTIVE', value: 'prod' }
      ],
      'IMAGE_TAG',
      'v2'
    )
    expect(merged).toEqual([
      { key: 'SPRING_PROFILES_ACTIVE', value: 'prod' },
      { key: 'IMAGE_TAG', value: 'v2' }
    ])
  })

  it('非法 tag 不写入环境变量', () => {
    expect(() => mergeImageTag([], 'IMAGE_TAG', 'bad tag')).toThrow('镜像 tag 无效')
  })
})

function freezeWindow(overrides: Partial<ReleaseFreezeWindow> = {}): ReleaseFreezeWindow {
  return {
    id: 'fw-1',
    env: 'prod',
    weekdays: [1],
    startTime: '02:00',
    endTime: '06:00',
    reason: '封网',
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('发布冻结窗口', () => {
  it('普通时段按星期与分钟匹配', () => {
    const window = freezeWindow()
    expect(matchFreezeWindow(window, new Date('2026-12-14T02:00:00'))).toBe(true)
    expect(matchFreezeWindow(window, new Date('2026-12-14T01:59:00'))).toBe(false)
    expect(matchFreezeWindow(window, new Date('2026-12-14T06:00:00'))).toBe(false)
    expect(matchFreezeWindow(window, new Date('2026-12-15T03:00:00'))).toBe(false)
  })

  it('跨午夜时开始日深夜与次日凌晨都命中', () => {
    const window = freezeWindow({ weekdays: [5], startTime: '22:00', endTime: '06:00' })
    expect(matchFreezeWindow(window, new Date('2026-12-18T23:30:00'))).toBe(true)
    expect(matchFreezeWindow(window, new Date('2026-12-19T05:30:00'))).toBe(true)
    expect(matchFreezeWindow(window, new Date('2026-12-19T06:00:00'))).toBe(false)
    expect(matchFreezeWindow(window, new Date('2026-12-17T23:30:00'))).toBe(false)
  })

  it('停用窗口不生效，按环境筛选', () => {
    const windows = [
      freezeWindow({ enabled: false }),
      freezeWindow({ id: 'fw-2', env: 'test' })
    ]
    expect(findActiveFreezeWindow(windows, 'prod', new Date('2026-12-14T03:00:00'))).toBeNull()
    expect(
      findActiveFreezeWindow(windows, 'test', new Date('2026-12-14T03:00:00'))?.id
    ).toBe('fw-2')
  })

  it('参数校验：星期、时间格式与相同起止', () => {
    expect(() =>
      validateFreezeWindow({
        env: 'prod',
        weekdays: [],
        startTime: '02:00',
        endTime: '06:00',
        reason: '',
        enabled: true
      })
    ).toThrow('至少选择一个星期')
    expect(() =>
      validateFreezeWindow({
        env: 'prod',
        weekdays: [7],
        startTime: '02:00',
        endTime: '06:00',
        reason: '',
        enabled: true
      })
    ).toThrow('0–6')
    expect(() =>
      validateFreezeWindow({
        env: 'prod',
        weekdays: [1],
        startTime: '2:00',
        endTime: '06:00',
        reason: '',
        enabled: true
      })
    ).toThrow('HH:mm')
    expect(() =>
      validateFreezeWindow({
        env: 'prod',
        weekdays: [1],
        startTime: '02:00',
        endTime: '02:00',
        reason: '',
        enabled: true
      })
    ).toThrow('不能相同')
    expect(
      validateFreezeWindow({
        env: 'prod',
        weekdays: [5, 1, 5],
        startTime: '02:00',
        endTime: '06:00',
        reason: ' 封网 ',
        enabled: false
      })
    ).toMatchObject({ weekdays: [1, 5], reason: '封网', enabled: false })
  })

  it('晋升方向只允许升高', () => {
    expect(() => assertPromotionDirection('local', 'test')).not.toThrow()
    expect(() => assertPromotionDirection('test', 'prod')).not.toThrow()
    expect(() => assertPromotionDirection('test', 'test')).toThrow('更高环境')
    expect(() => assertPromotionDirection('prod', 'test')).toThrow('更高环境')
  })
})
