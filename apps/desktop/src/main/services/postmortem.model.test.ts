import { describe, expect, it } from 'vitest'
import type {
  AiAuditRecord,
  AlertNotification,
  FaultEventDetail,
  PostmortemDraft,
  PostmortemKnowledgeEntry,
  ReleaseRecord,
  ScriptRunSummary
} from '../../shared/api'
import {
  applyPostmortemReview,
  buildPostmortemDraft,
  computePostmortemWindow,
  defaultPostmortemConditions,
  normalizePostmortemGenerateInput,
  normalizePostmortemQuery,
  normalizePostmortemReviewInput,
  POSTMORTEM_MAX_STATEMENTS,
  POSTMORTEM_MAX_TIMELINE
} from './postmortem.model'

function event(overrides: Partial<FaultEventDetail> = {}): FaultEventDetail {
  return {
    id: 'event-1',
    connectionId: 'conn-a',
    connectionName: '测试机',
    env: 'test',
    source: 'monitor',
    status: 'recovered',
    severity: 'warning',
    title: '容器 api 健康异常',
    targetContainerId: 'abc123def456',
    targetContainerName: 'api-1',
    project: 'shop',
    policyId: 'policy-1',
    createdAt: '2026-12-11T10:00:00.000Z',
    updatedAt: '2026-12-11T10:30:00.000Z',
    conclusion: '发现 1 项已确认异常：服务未运行',
    evidence: [],
    findings: [],
    timeline: [],
    plan: null,
    verification: {
      windowMs: 60_000,
      intervalMs: 3_000,
      attempts: 0,
      lastProbeAt: null,
      result: null,
      detail: ''
    },
    approvalId: null,
    handover: null,
    autoRecovered: false,
    ...overrides
  }
}

function evidence(
  id: string,
  status: 'ok' | 'failed' | 'denied' | 'skipped',
  detail = '完整日志正文不应进入复盘'
): FaultEventDetail['evidence'][number] {
  return {
    id,
    title: `证据 ${id}`,
    source: 'docker',
    status,
    collectedAt: '2026-12-11T10:05:00.000Z',
    summary: `摘要 ${id}`,
    ...(status === 'ok' ? {} : { error: `错误 ${id}` }),
    detail
  }
}

function release(
  id: string,
  connectionId: string,
  startedAt: string,
  status: ReleaseRecord['status'] = 'succeeded'
): ReleaseRecord {
  return {
    id,
    applicationId: 'app-1',
    applicationName: 'api',
    env: 'test',
    connectionId,
    connectionName: '测试机',
    project: 'shop',
    imageTag: 'v1.2.3',
    deployId: 'deploy-1',
    deployVersion: 3,
    status,
    healthStatus: 'passed',
    rollbackOf: null,
    promotionOf: null,
    planId: null,
    planBatchIndex: null,
    ticketId: null,
    imageDigests: [],
    trigger: 'ui',
    autoRollback: false,
    message: '',
    startedAt,
    finishedAt: startedAt
  }
}

function notification(id: string, connectionId: string | undefined, createdAt: string): AlertNotification {
  return {
    id,
    ruleId: 'rule-1',
    ruleName: '磁盘告警',
    severity: 'warning',
    metric: 'diskPercent',
    operator: 'gt',
    threshold: 80,
    value: 92,
    ...(connectionId
      ? { connectionId, connectionName: '测试机' }
      : {}),
    templateId: 'ssh-metrics',
    templateName: '主机指标',
    message: '通知正文不应进入复盘',
    createdAt,
    read: false
  }
}

function scriptRun(id: string, connectionId: string, startedAt: string): ScriptRunSummary {
  return {
    id,
    scriptId: null,
    scriptName: '重启服务',
    connectionId,
    connectionName: '测试机',
    env: 'test',
    interpreter: 'bash',
    contentHash: 'hash',
    status: 'failed',
    exitCode: 1,
    startedAt,
    finishedAt: startedAt,
    durationMs: 1200,
    outputTruncated: false,
    verifyStatus: 'skipped',
    approvalId: null,
    origin: 'agent'
  }
}

function audit(id: string, connectionId: string, at: string): AiAuditRecord {
  return {
    at,
    source: 'agent',
    tool: id,
    connectionId,
    status: 'error',
    durationMs: 30,
    args: '{"password":"secret"}',
    error: '工具失败'
  }
}

function draftFrom(overrides: Partial<FaultEventDetail> = {}): PostmortemDraft {
  const body = buildPostmortemDraft({
    event: event(overrides),
    lookbackHours: 24,
    releases: [],
    notifications: [],
    scriptRuns: [],
    audits: []
  })
  return {
    id: 'draft-1',
    status: 'draft',
    createdAt: '2026-12-11T11:00:00.000Z',
    updatedAt: '2026-12-11T11:00:00.000Z',
    review: null,
    ...body
  }
}

describe('postmortem model 输入与窗口', () => {
  it('事件 ID 必填，回看时长按 1–168 收敛', () => {
    expect(() => normalizePostmortemGenerateInput({ eventId: ' ' })).toThrow('事件 ID 不能为空')
    expect(normalizePostmortemGenerateInput({ eventId: 'e1' }).lookbackHours).toBe(24)
    expect(normalizePostmortemGenerateInput({ eventId: 'e1', lookbackHours: 999 }).lookbackHours).toBe(168)
    expect(normalizePostmortemGenerateInput({ eventId: 'e1', lookbackHours: -1 }).lookbackHours).toBe(1)
  })

  it('查询状态非法时忽略并按上限收敛', () => {
    const query = normalizePostmortemQuery({
      eventId: ' e1 ',
      status: 'unknown' as never,
      limit: 999
    })
    expect(query).toMatchObject({ eventId: 'e1', status: null, limit: 100 })
  })

  it('窗口从事件建立前回看到最后更新时间', () => {
    const window = computePostmortemWindow(event(), 24)
    expect(window.start).toBe('2026-12-10T10:00:00.000Z')
    expect(window.end).toBe('2026-12-11T10:30:00.000Z')
  })
})

describe('postmortem model 事实、假设与缺口', () => {
  const fullEvent = event({
    evidence: [
      evidence('ev-ok', 'ok'),
      evidence('ev-failed', 'failed'),
      evidence('ev-denied', 'denied')
    ],
    findings: [
      {
        id: 'container-not-running',
        severity: 'critical',
        kind: 'confirmed',
        title: '服务未运行',
        detail: '容器状态为 exited',
        evidenceIds: ['ev-ok']
      },
      {
        id: 'recent-deploy',
        severity: 'info',
        kind: 'suspected',
        title: '近期存在部署变更',
        detail: '同项目有部署',
        evidenceIds: ['ev-ok']
      },
      {
        id: 'missing-health-signal',
        severity: 'warning',
        kind: 'pending',
        title: '缺少健康信号',
        detail: '没有 healthcheck',
        evidenceIds: ['ev-ok']
      }
    ],
    timeline: [
      {
        id: 'created',
        label: '建立事件',
        status: 'succeeded',
        startedAt: '2026-12-11T10:00:00.000Z',
        finishedAt: '2026-12-11T10:00:00.000Z',
        detail: ''
      },
      {
        id: 'verify',
        label: '验证',
        status: 'failed',
        startedAt: '2026-12-11T10:20:00.000Z',
        finishedAt: '2026-12-11T10:21:00.000Z',
        detail: '探测超时'
      }
    ],
    verification: {
      windowMs: 60_000,
      intervalMs: 3_000,
      attempts: 3,
      lastProbeAt: '2026-12-11T10:21:00.000Z',
      result: 'not-recovered',
      detail: '健康检查仍失败'
    },
    handover: '需要人工检查启动参数',
    status: 'failed'
  })

  const body = buildPostmortemDraft({
    event: fullEvent,
    lookbackHours: 24,
    releases: [
      release('rel-a', 'conn-a', '2026-12-11T09:30:00.000Z', 'failed'),
      release('rel-b', 'conn-b', '2026-12-11T09:40:00.000Z')
    ],
    notifications: [
      notification('n-a', 'conn-a', '2026-12-11T10:02:00.000Z'),
      notification('n-b', 'conn-b', '2026-12-11T10:03:00.000Z'),
      notification('n-c', undefined, '2026-12-11T10:04:00.000Z')
    ],
    scriptRuns: [scriptRun('s-a', 'conn-a', '2026-12-11T10:10:00.000Z')],
    audits: [audit('ops_fault_recover', 'conn-a', '2026-12-11T10:15:00.000Z')]
  })

  it('已确认判定与成功证据进入事实', () => {
    expect(body.facts.some((item) => item.id === 'finding-container-not-running')).toBe(true)
    expect(body.facts.some((item) => item.id === 'evidence-collected')).toBe(true)
    const fact = body.facts.find((item) => item.id === 'finding-container-not-running')
    expect(fact?.evidence.map((item) => item.id)).toContain('ev-ok')
  })

  it('推测判定与近期发布进入假设，文案不写成因果', () => {
    const suspected = body.assumptions.find((item) => item.id === 'finding-recent-deploy')
    const releaseAssumption = body.assumptions.find((item) => item.id === 'release-related')
    expect(suspected?.detail).toContain('尚未验证')
    expect(releaseAssumption?.detail).toContain('可能相关')
    expect(releaseAssumption?.detail).not.toContain('导致')
  })

  it('采集失败、待验证、验证失败与转人工进入缺口', () => {
    const ids = body.gaps.map((item) => item.id)
    expect(ids).toEqual(
      expect.arrayContaining([
        'evidence-ev-failed',
        'evidence-ev-denied',
        'finding-missing-health-signal',
        'verification-failed',
        'handover',
        'event-unclosed',
        'script-failed',
        'audit-failed',
        'timeline-verify'
      ])
    )
  })

  it('只按同连接过滤发布、通知、脚本与审计', () => {
    const refs = body.timeline.flatMap((item) => item.evidence.map((ref) => ref.id))
    expect(refs).toContain('rel-a')
    expect(refs).not.toContain('rel-b')
    expect(refs).toContain('n-a')
    expect(refs).not.toContain('n-b')
    expect(refs).not.toContain('n-c')
    expect(refs).toContain('s-a')
    expect(refs).toContain('2026-12-11T10:15:00.000Z#ops_fault_recover')
  })

  it('时间线按时间升序，未知时间排在最后', () => {
    const times = body.timeline.map((item) => item.at)
    const known = times.filter((item): item is string => item !== null)
    expect(known).toEqual([...known].sort((a, b) => a.localeCompare(b)))
  })

  it('不复制证据正文、通知正文与审计参数', () => {
    const text = JSON.stringify(body)
    expect(text).not.toContain('完整日志正文不应进入复盘')
    expect(text).not.toContain('通知正文不应进入复盘')
    expect(text).not.toContain('secret')
  })

  it('来源失败时生成缺口并标注结论不完整', () => {
    const failedBody = buildPostmortemDraft({
      event: event(),
      lookbackHours: 24,
      releases: [],
      notifications: [],
      scriptRuns: [],
      audits: [],
      sourceErrors: {
        release: '读取 releases.json 失败',
        audit: '读取 ai-audit.jsonl 失败'
      }
    })
    expect(failedBody.gaps.map((item) => item.id)).toEqual(
      expect.arrayContaining(['source-release', 'source-audit'])
    )
    expect(failedBody.headline).toContain('来源读取失败')
    expect(failedBody.sources.find((item) => item.id === 'release')?.status).toBe('failed')
  })

  it('超过上限时截断并写入说明', () => {
    const manyFindings = Array.from({ length: POSTMORTEM_MAX_STATEMENTS + 5 }, (_, index) => ({
      id: `finding-${index}`,
      severity: 'warning' as const,
      kind: 'confirmed' as const,
      title: `判定 ${index}`,
      detail: '详情',
      evidenceIds: []
    }))
    const longTimeline = Array.from({ length: POSTMORTEM_MAX_TIMELINE + 5 }, (_, index) => ({
      id: `step-${index}`,
      label: `步骤 ${index}`,
      status: 'succeeded' as const,
      startedAt: `2026-12-11T10:${`${index}`.padStart(2, '0')}:00.000Z`,
      finishedAt: `2026-12-11T10:${`${index}`.padStart(2, '0')}:30.000Z`,
      detail: ''
    }))
    const truncated = buildPostmortemDraft({
      event: event({ findings: manyFindings, timeline: longTimeline }),
      lookbackHours: 24,
      releases: [],
      notifications: [],
      scriptRuns: [],
      audits: []
    })
    expect(truncated.facts).toHaveLength(POSTMORTEM_MAX_STATEMENTS)
    expect(truncated.timeline).toHaveLength(POSTMORTEM_MAX_TIMELINE)
    expect(truncated.notes.join(' ')).toContain('截断')
  })
})

describe('postmortem model 后续检查项', () => {
  it('按信号生成后续项，全部需要人工确认并带适用条件', () => {
    const body = buildPostmortemDraft({
      event: event({
        policyId: null,
        status: 'failed',
        findings: [
          {
            id: 'missing-health-signal',
            severity: 'warning',
            kind: 'pending',
            title: '缺少健康信号',
            detail: '没有 healthcheck',
            evidenceIds: []
          },
          {
            id: 'container-unstable',
            severity: 'warning',
            kind: 'confirmed',
            title: '容器异常退出或反复重启',
            detail: '重启 3 次',
            evidenceIds: []
          },
          {
            id: 'disk-high-usage',
            severity: 'warning',
            kind: 'confirmed',
            title: '磁盘使用率过高',
            detail: '使用率 95%',
            evidenceIds: []
          }
        ],
        verification: {
          windowMs: 60_000,
          intervalMs: 3_000,
          attempts: 3,
          lastProbeAt: null,
          result: 'not-recovered',
          detail: '未恢复'
        }
      }),
      lookbackHours: 24,
      releases: [release('rel-a', 'conn-a', '2026-12-11T09:30:00.000Z')],
      notifications: [],
      scriptRuns: [],
      audits: []
    })

    const ids = body.followUps.map((item) => item.id)
    expect(ids).toEqual(
      expect.arrayContaining([
        'followup-policy',
        'followup-healthcheck',
        'followup-evidence',
        'followup-restart',
        'followup-disk',
        'followup-release',
        'followup-verify',
        'followup-assumption',
        'followup-runbook'
      ])
    )
    expect(body.followUps.every((item) => item.requiresApproval)).toBe(true)
    expect(body.followUps[0].applicableConditions).toEqual(
      defaultPostmortemConditions(event())
    )
    expect(body.followUps.length).toBeLessThanOrEqual(12)
  })
})

describe('postmortem model 审核与版本', () => {
  const reviewInput = normalizePostmortemReviewInput({
    draftId: 'draft-1',
    decision: 'approved',
    reviewer: ' 张三 ',
    comment: '根因确认',
    applicableConditions: ['环境=测试', '环境=测试', ' 连接=测试机 ']
  })

  it('审核人必填，驳回必须填写原因，通过必须填写适用条件', () => {
    expect(() =>
      normalizePostmortemReviewInput({
        draftId: 'draft-1',
        decision: 'approved',
        reviewer: ' ',
        applicableConditions: ['环境=测试']
      })
    ).toThrow('请填写审核人')
    expect(() =>
      normalizePostmortemReviewInput({
        draftId: 'draft-1',
        decision: 'rejected',
        reviewer: '张三'
      })
    ).toThrow('驳回时必须填写原因')
    expect(() =>
      normalizePostmortemReviewInput({
        draftId: 'draft-1',
        decision: 'approved',
        reviewer: '张三',
        applicableConditions: [' ']
      })
    ).toThrow('至少填写 1 条适用条件')
    expect(reviewInput.applicableConditions).toEqual(['环境=测试', '连接=测试机'])
    expect(reviewInput.reviewer).toBe('张三')
  })

  it('通过后生成 v1 知识条目，旧 active 条目转为 superseded', () => {
    const draft = draftFrom()
    const oldEntry = {
      id: 'entry-0',
      draftId: 'old-draft',
      eventId: draft.eventId,
      connectionId: draft.connectionId,
      connectionName: draft.connectionName,
      env: draft.env,
      title: draft.title,
      version: 1,
      status: 'active',
      applicableConditions: ['环境=测试'],
      facts: [],
      followUps: [],
      evidenceRefs: [],
      reviewer: '李四',
      reviewComment: '',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    } satisfies PostmortemKnowledgeEntry

    const outcome = applyPostmortemReview({
      draft,
      entries: [oldEntry],
      review: reviewInput,
      now: '2026-12-11T12:00:00.000Z',
      entryId: 'entry-1'
    })

    expect(outcome.draft.status).toBe('approved')
    expect(outcome.draft.review?.entryId).toBe('entry-1')
    expect(outcome.entry?.version).toBe(2)
    expect(outcome.entry?.status).toBe('active')
    expect(outcome.entry?.applicableConditions).toEqual(['环境=测试', '连接=测试机'])
    expect(outcome.superseded.map((item) => item.id)).toEqual(['entry-0'])
  })

  it('驳回不生成知识条目，已审核草稿不能重复审核', () => {
    const draft = draftFrom()
    const outcome = applyPostmortemReview({
      draft,
      entries: [],
      review: normalizePostmortemReviewInput({
        draftId: draft.id,
        decision: 'rejected',
        reviewer: '张三',
        comment: '证据不足'
      }),
      now: '2026-12-11T12:00:00.000Z',
      entryId: 'entry-1'
    })
    expect(outcome.draft.status).toBe('rejected')
    expect(outcome.entry).toBeNull()
    expect(outcome.superseded).toEqual([])
    expect(() =>
      applyPostmortemReview({
        draft: outcome.draft,
        entries: [],
        review: reviewInput,
        now: '2026-12-11T12:10:00.000Z',
        entryId: 'entry-2'
      })
    ).toThrow('不能重复审核')
  })
})
