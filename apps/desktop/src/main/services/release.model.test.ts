import { describe, expect, it } from 'vitest'
import type {
  ReleaseApplicationInput,
  ReleaseBatchInput,
  ReleaseFreezeWindow,
  ReleaseTicket
} from '../../shared/api'
import {
  assertArtifactEnvKey,
  assertHmacSecret,
  assertImageTag,
  assertPromotionDirection,
  assertMigrationNote,
  assertReleaseEnvironment,
  assertReleaseObservationConfig,
  assertTagAllowed,
  assertTagPatterns,
  assertTicketUsable,
  buildWebhookSignature,
  calculateReleaseBatches,
  effectiveTicketStatus,
  findActiveFreezeWindow,
  matchFreezeWindow,
  matchTagPatterns,
  mergeImageTag,
  normalizeReleaseObservationConfig,
  resolvePrecheckGate,
  validateFreezeWindow,
  validateReleaseApplication,
  validateReleaseBatchInput,
  validateReleaseTicketInput,
  verifyWebhookSignature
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
    tagPatterns: [],
    registry: null,
    verifyImages: false,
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

describe('tag 白名单', () => {
  it('glob 匹配与空列表放行', () => {
    expect(matchTagPatterns('v1.2.3', ['v*'])).toBe(true)
    expect(matchTagPatterns('release-1', ['v*'])).toBe(false)
    expect(matchTagPatterns('v1', [])).toBe(true)
    expect(matchTagPatterns('a1', ['a?'])).toBe(true)
    expect(matchTagPatterns('a12', ['a?'])).toBe(false)
    expect(() => assertTagAllowed('release-1', ['v*'])).toThrow('不在白名单')
  })

  it('去重、校验非法模式与数量上限', () => {
    expect(assertTagPatterns([' v* ', 'v*', 'release-?'])).toEqual(['v*', 'release-?'])
    expect(() => assertTagPatterns(['v('])).toThrow('无效')
    expect(() =>
      assertTagPatterns(Array.from({ length: 21 }, (_, index) => `v${index}*`))
    ).toThrow('最多 20 条')
  })
})

describe('批量发布参数与分组', () => {
  const base = (overrides: Partial<ReleaseBatchInput> = {}): ReleaseBatchInput => ({
    name: '批量一',
    items: [
      { applicationId: 'a', imageTag: 'v1' },
      { applicationId: 'b', imageTag: 'v2' }
    ],
    batchMode: 'count',
    batchCount: 2,
    batchPercent: 50,
    intervalMs: 0,
    stopOnFailure: true,
    ...overrides
  })

  it('默认 stopOnFailure 与批次分组', () => {
    const valid = validateReleaseBatchInput(base())
    expect(valid.stopOnFailure).toBe(true)
    expect(valid.items.map((item) => item.ticketId)).toEqual([null, null])
    expect(calculateReleaseBatches(5, 'count', 2, 50).map((item) => item.itemIndexes.length)).toEqual([
      3, 2
    ])
    expect(calculateReleaseBatches(5, 'percent', 2, 40).map((item) => item.itemIndexes.length)).toEqual([
      2, 2, 1
    ])
    expect(calculateReleaseBatches(0, 'count', 2, 50)).toEqual([])
  })

  it('拒绝重复应用、越界批次与非法间隔', () => {
    expect(() =>
      validateReleaseBatchInput(
        base({
          items: [
            { applicationId: 'a', imageTag: 'v1' },
            { applicationId: 'a', imageTag: 'v2' }
          ]
        })
      )
    ).toThrow('不能重复')
    expect(() => validateReleaseBatchInput(base({ batchCount: 11 }))).toThrow('1–10')
    expect(() => validateReleaseBatchInput(base({ batchPercent: 5 }))).toThrow('10–100')
    expect(() => validateReleaseBatchInput(base({ intervalMs: 600_001 }))).toThrow('0–600000')
  })

  it('items 数量与名称边界', () => {
    expect(() => validateReleaseBatchInput(base({ name: '' }))).toThrow('计划名称')
    expect(() =>
      validateReleaseBatchInput(
        base({ items: Array.from({ length: 21 }, (_, index) => ({ applicationId: `${index}`, imageTag: 'v1' })) })
      )
    ).toThrow('最多 20 个应用')
  })
})

describe('工单校验', () => {
  const ticket = (overrides: Partial<ReleaseTicket> = {}): ReleaseTicket => ({
    id: 'ticket-1',
    applicationId: 'app-1',
    applicationName: '订单服务',
    env: 'prod',
    connectionId: 'conn-prod',
    imageTag: 'v2',
    reason: '修复缺陷',
    requester: '张三',
    status: 'approved',
    approver: '李四',
    reviewNote: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    decidedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-01-02T00:00:00.000Z',
    validHours: 24,
    releaseId: null,
    ...overrides
  })

  it('默认值与有效期边界', () => {
    const valid = validateReleaseTicketInput({
      applicationId: 'app-1',
      imageTag: 'v2',
      reason: '修复'
    })
    expect(valid.requester).toBe('本机用户')
    expect(valid.validHours).toBe(24)
    expect(() =>
      validateReleaseTicketInput({
        applicationId: 'app-1',
        imageTag: 'v2',
        reason: '修复',
        validHours: 0
      })
    ).toThrow('1–168')
    expect(() =>
      validateReleaseTicketInput({ applicationId: 'app-1', imageTag: 'v2', reason: '' })
    ).toThrow('原因不能为空')
  })

  it('过期状态与可用性', () => {
    const now = new Date('2026-01-03T00:00:00.000Z').getTime()
    const expired = ticket({ expiresAt: '2026-01-02T00:00:00.000Z' })
    expect(effectiveTicketStatus(expired, now)).toBe('expired')
    expect(() => assertTicketUsable(expired, 'app-1', 'v2', now)).toThrow('已过期')

    expect(() => assertTicketUsable(null, 'app-1', 'v2', now)).toThrow('必须关联')
    expect(() => assertTicketUsable(ticket(), 'app-2', 'v2', now)).toThrow('目标应用不一致')
    expect(() => assertTicketUsable(ticket(), 'app-1', 'v3', now)).toThrow('镜像 tag 不一致')
    expect(() => assertTicketUsable(ticket({ status: 'used' }), 'app-1', 'v2', now)).toThrow(
      '已被使用'
    )
    expect(() =>
      assertTicketUsable(ticket({ status: 'pending' }), 'app-1', 'v2', now)
    ).toThrow('尚未审批')
    const valid = ticket({ expiresAt: '2026-01-04T00:00:00.000Z' })
    expect(assertTicketUsable(valid, 'app-1', 'v2', now)).toBeUndefined()
  })
})

describe('Webhook HMAC', () => {
  it('签名正确、错误密钥与过期时间戳', () => {
    const now = 1_800_000_000_000
    const timestamp = String(Math.floor(now / 1000))
    const payload = '{"imageTag":"v2"}'
    const signature = buildWebhookSignature('secret-1234567890', timestamp, payload)
    expect(verifyWebhookSignature('secret-1234567890', timestamp, payload, signature, now)).toBe(
      true
    )
    expect(
      verifyWebhookSignature('other-secret-123456', timestamp, payload, signature, now)
    ).toBe(false)
    expect(
      verifyWebhookSignature(
        'secret-1234567890',
        String(Math.floor(now / 1000) - 301),
        payload,
        buildWebhookSignature('secret-1234567890', String(Math.floor(now / 1000) - 301), payload),
        now
      )
    ).toBe(false)
    expect(verifyWebhookSignature('secret-1234567890', 'abc', payload, signature, now)).toBe(false)
  })

  it('密钥长度校验', () => {
    expect(() => assertHmacSecret('short')).toThrow('16–128')
    expect(assertHmacSecret('1234567890abcdef')).toBe('1234567890abcdef')
  })
})

describe('发布前检查与观察配置', () => {
  it('观察配置默认关闭并校验边界', () => {
    const base = assertReleaseObservationConfig(undefined)
    expect(base.enabled).toBe(false)
    expect(base.windowSec).toBe(300)
    expect(base.intervalSec).toBe(15)
    expect(base.errorKeywords).toContain('ERROR')

    expect(() =>
      assertReleaseObservationConfig({
        enabled: true,
        windowSec: 30,
        intervalSec: 15,
        httpUrl: '',
        maxErrorRatePercent: 5,
        maxLatencyMs: 2000,
        errorKeywords: []
      })
    ).toThrow('60–1800')
    expect(() =>
      assertReleaseObservationConfig({
        enabled: true,
        windowSec: 60,
        intervalSec: 120,
        httpUrl: '',
        maxErrorRatePercent: 5,
        maxLatencyMs: 2000,
        errorKeywords: []
      })
    ).toThrow('不能大于观察窗口')
    expect(() =>
      assertReleaseObservationConfig({
        enabled: true,
        windowSec: 120,
        intervalSec: 15,
        httpUrl: 'ftp://example.com',
        maxErrorRatePercent: 5,
        maxLatencyMs: 2000,
        errorKeywords: []
      })
    ).toThrow('只支持 http / https')
  })

  it('关键字去重并限制数量与长度', () => {
    const valid = assertReleaseObservationConfig({
      enabled: true,
      windowSec: 120,
      intervalSec: 10,
      httpUrl: 'http://127.0.0.1/health',
      maxErrorRatePercent: 10,
      maxLatencyMs: 1500,
      errorKeywords: [' ERROR ', 'ERROR', 'panic']
    })
    expect(valid.errorKeywords).toEqual(['ERROR', 'panic'])

    expect(() =>
      assertReleaseObservationConfig({
        enabled: true,
        windowSec: 120,
        intervalSec: 10,
        httpUrl: '',
        maxErrorRatePercent: 10,
        maxLatencyMs: 1500,
        errorKeywords: Array.from({ length: 21 }, (_, index) => `E${index}`)
      })
    ).toThrow('最多 20')
    expect(() =>
      assertReleaseObservationConfig({
        enabled: true,
        windowSec: 120,
        intervalSec: 10,
        httpUrl: '',
        maxErrorRatePercent: 10,
        maxLatencyMs: 1500,
        errorKeywords: ['x'.repeat(51)]
      })
    ).toThrow('过长')
  })

  it('旧观察配置归一与迁移说明', () => {
    const normalized = normalizeReleaseObservationConfig({
      enabled: true,
      windowSec: 30,
      intervalSec: 200,
      httpUrl: 'not-a-url',
      maxErrorRatePercent: 150,
      maxLatencyMs: 10,
      errorKeywords: ['ERROR', 1]
    })
    expect(normalized.enabled).toBe(true)
    expect(normalized.windowSec).toBe(300)
    expect(normalized.intervalSec).toBe(15)
    expect(normalized.httpUrl).toBe('')
    expect(normalized.maxErrorRatePercent).toBe(5)
    expect(normalized.maxLatencyMs).toBe(2000)
    expect(normalized.errorKeywords).toEqual(['ERROR'])

    expect(assertMigrationNote('  先执行 DB 迁移  ')).toBe('先执行 DB 迁移')
    expect(assertMigrationNote(undefined)).toBe('')
    expect(() => assertMigrationNote('x'.repeat(501))).toThrow('500')
  })

  it('门禁汇总：阻塞优先，其次人工，否则放行', () => {
    expect(resolvePrecheckGate([{ status: 'pass' }, { status: 'warn' }])).toBe('allow')
    expect(resolvePrecheckGate([{ status: 'pass' }, { status: 'manual' }])).toBe('manual')
    expect(
      resolvePrecheckGate([{ status: 'manual' }, { status: 'blocked' }])
    ).toBe('stop')
  })
})
