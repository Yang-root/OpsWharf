import { describe, expect, it } from 'vitest'
import type {
  ReleaseObservationConfig,
  ReleaseObservationSample
} from '../../shared/api'
import {
  countKeywordMatches,
  evaluateObservationOutcome,
  isObservationSampleFailure
} from './release.observation'

const config: ReleaseObservationConfig = {
  enabled: true,
  windowSec: 120,
  intervalSec: 15,
  httpUrl: 'http://127.0.0.1/health',
  maxErrorRatePercent: 5,
  maxLatencyMs: 2000,
  errorKeywords: ['ERROR', 'panic']
}

function sample(overrides: Partial<ReleaseObservationSample> = {}): ReleaseObservationSample {
  return {
    at: '2026-01-01T00:00:00.000Z',
    containersTotal: 2,
    containersRunning: 2,
    containersUnhealthy: 0,
    containersOk: true,
    httpAttempted: true,
    httpStatus: 200,
    latencyMs: 50,
    detail: '正常',
    ...overrides
  }
}

const noLogs = { hits: 0, matches: [], warnings: [] }

describe('发布后观察判定', () => {
  it('容器稳定、HTTP 达标且无关键字时通过', () => {
    const outcome = evaluateObservationOutcome(
      config,
      [sample(), sample({ latencyMs: 150 })],
      noLogs,
      null
    )
    expect(outcome.status).toBe('passed')
    expect(outcome.recommendation).toBe('none')
    expect(outcome.errorRatePercent).toBe(0)
    expect(outcome.latencyAvgMs).toBe(100)
    expect(outcome.latencyMaxMs).toBe(150)
  })

  it('容器异常建议回滚，HTTP 错误率超限建议回滚', () => {
    const containerFailure = evaluateObservationOutcome(
      config,
      [sample(), sample({ containersOk: false, containersUnhealthy: 1 })],
      noLogs,
      null
    )
    expect(containerFailure.status).toBe('failed')
    expect(containerFailure.recommendation).toBe('rollback')
    expect(containerFailure.message).toContain('容器异常')

    const httpFailure = evaluateObservationOutcome(
      config,
      [
        sample(),
        sample({ httpStatus: 500 }),
        sample({ httpStatus: null }),
        sample({ httpStatus: 503 })
      ],
      noLogs,
      null
    )
    expect(httpFailure.status).toBe('failed')
    expect(httpFailure.recommendation).toBe('rollback')
    expect(httpFailure.errorRatePercent).toBe(75)
    expect(httpFailure.message).toContain('错误率')
  })

  it('延迟超限、日志命中与无采样建议人工', () => {
    const slow = evaluateObservationOutcome(
      config,
      [sample({ latencyMs: 3000 })],
      noLogs,
      null
    )
    expect(slow.status).toBe('failed')
    expect(slow.recommendation).toBe('manual')
    expect(slow.message).toContain('延迟')

    const logs = evaluateObservationOutcome(
      config,
      [sample()],
      {
        hits: 2,
        matches: [{ container: 'shop-app-1', keyword: 'ERROR', excerpt: 'ERROR boom' }],
        warnings: []
      },
      null
    )
    expect(logs.status).toBe('failed')
    expect(logs.recommendation).toBe('manual')
    expect(logs.message).toContain('错误日志')

    const empty = evaluateObservationOutcome(config, [], noLogs, '连接失败')
    expect(empty.status).toBe('failed')
    expect(empty.recommendation).toBe('manual')
    expect(empty.message).toContain('未采集到有效数据')
  })

  it('单次采样失败判定与关键字匹配大小写不敏感', () => {
    expect(isObservationSampleFailure(sample())).toBe(false)
    expect(isObservationSampleFailure(sample({ containersOk: false }))).toBe(true)
    expect(isObservationSampleFailure(sample({ httpStatus: 500 }))).toBe(true)
    expect(
      isObservationSampleFailure(sample({ httpAttempted: false, httpStatus: null }))
    ).toBe(false)

    const matched = countKeywordMatches(
      'INFO start\nerror: boom\nPanic: fatal\nERROR again\n',
      ['ERROR', 'panic']
    )
    expect(matched.hits).toBe(3)
    expect(matched.matches[0]?.keyword).toBe('ERROR')
    expect(matched.matches[1]?.keyword).toBe('panic')
    expect(countKeywordMatches('all good', ['ERROR']).hits).toBe(0)
  })
})
