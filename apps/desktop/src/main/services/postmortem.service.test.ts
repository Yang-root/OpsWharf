import { describe, expect, it, vi } from 'vitest'
import type { FaultEventDetail, PostmortemDraft } from '../../shared/api'
import type { PostmortemReviewCommit } from '../models/postmortem.repository'
import {
  createPostmortemDraft,
  generatePostmortem,
  listPostmortems,
  reviewPostmortem,
  type PostmortemDeps
} from './postmortem.service'
import { buildPostmortemDraft } from './postmortem.model'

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
    conclusion: '',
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

function draft(overrides: Partial<PostmortemDraft> = {}): PostmortemDraft {
  const body = buildPostmortemDraft({
    event: event(),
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
    ...body,
    ...overrides
  }
}

function deps(overrides: Partial<PostmortemDeps> = {}): PostmortemDeps {
  return {
    getFaultEvent: async () => event(),
    listReleases: async () => [],
    listNotifications: async () => [],
    listScriptRuns: async () => [],
    listAudits: async () => [],
    saveDraft: async () => {},
    listDrafts: async () => [],
    getDraft: async () => null,
    listKnowledge: async () => [],
    commitReview: async () => {},
    now: () => Date.parse('2026-12-11T12:00:00.000Z'),
    randomId: () => 'generated-id',
    ...overrides
  }
}

describe('generatePostmortem', () => {
  it('返回草稿与逐源状态，且不落盘', async () => {
    const saveDraft = vi.fn(async () => {})
    const result = await generatePostmortem(
      { eventId: 'event-1' },
      { deps: deps({ saveDraft }) }
    )
    expect(result.status).toBe('draft')
    expect(result.sources.map((item) => item.id)).toEqual([
      'fault',
      'release',
      'notification',
      'script-run',
      'audit'
    ])
    expect(result.sources.filter((item) => item.id !== 'fault').every((item) => item.status === 'empty')).toBe(true)
    expect(saveDraft).not.toHaveBeenCalled()
  })

  it('单一来源失败仍返回草稿并写入证据缺口', async () => {
    const result = await generatePostmortem(
      { eventId: 'event-1', lookbackHours: 12 },
      {
        deps: deps({
          listReleases: async () => {
            throw new Error('读取 releases.json 失败')
          }
        })
      }
    )
    expect(result.sources.find((item) => item.id === 'release')?.status).toBe('failed')
    expect(result.gaps.some((item) => item.id === 'source-release')).toBe(true)
    expect(result.headline).toContain('结论不完整')
  })

  it('scope 外连接在读取其他来源前拒绝', async () => {
    const listReleases = vi.fn(async () => [])
    await expect(
      generatePostmortem(
        { eventId: 'event-1' },
        {
          deps: deps({ listReleases }),
          scope: new Set(['conn-b'])
        }
      )
    ).rejects.toThrow('不在当前任务授权范围内')
    expect(listReleases).not.toHaveBeenCalled()
  })

  it('事件不存在时直接报错', async () => {
    await expect(
      generatePostmortem(
        { eventId: 'missing' },
        { deps: deps({ getFaultEvent: async () => null }) }
      )
    ).rejects.toThrow('故障事件不存在')
  })
})

describe('createPostmortemDraft', () => {
  it('同一事件已有草稿时替换内容并保留 ID 与建立时间', async () => {
    const existing = draft({ id: 'old-draft', createdAt: '2026-12-11T09:00:00.000Z' })
    const saveDraft = vi.fn(async () => {})
    const saved = await createPostmortemDraft(
      { eventId: 'event-1' },
      {
        deps: deps({
          listDrafts: async () => [existing],
          saveDraft
        })
      }
    )
    expect(saved.id).toBe('old-draft')
    expect(saved.createdAt).toBe('2026-12-11T09:00:00.000Z')
    expect(saved.updatedAt).toBe('2026-12-11T12:00:00.000Z')
    expect(saveDraft).toHaveBeenCalledTimes(1)
  })

  it('没有草稿时生成新 ID 并保存', async () => {
    const saveDraft = vi.fn(async () => {})
    const saved = await createPostmortemDraft(
      { eventId: 'event-1' },
      { deps: deps({ saveDraft }) }
    )
    expect(saved.id).toBe('generated-id')
    expect(saveDraft).toHaveBeenCalledTimes(1)
  })
})

describe('reviewPostmortem', () => {
  it('审核通过后提交草稿与知识条目', async () => {
    const commits: PostmortemReviewCommit[] = []
    const result = await reviewPostmortem(
      {
        draftId: 'draft-1',
        decision: 'approved',
        reviewer: '张三',
        comment: '根因确认',
        applicableConditions: ['环境=测试', '连接=测试机']
      },
      {
        deps: deps({
          getDraft: async () => draft(),
          commitReview: async (value) => {
            commits.push(value)
          }
        })
      }
    )
    expect(result.draft.status).toBe('approved')
    expect(result.entry?.version).toBe(1)
    expect(commits[0]?.entry?.id).toBe('generated-id')
    expect(commits[0]?.supersededIds).toEqual([])
  })

  it('驳回不生成知识条目但保留审核记录', async () => {
    const commits: PostmortemReviewCommit[] = []
    const result = await reviewPostmortem(
      {
        draftId: 'draft-1',
        decision: 'rejected',
        reviewer: '李四',
        comment: '证据不足'
      },
      {
        deps: deps({
          getDraft: async () => draft(),
          commitReview: async (value) => {
            commits.push(value)
          }
        })
      }
    )
    expect(result.draft.status).toBe('rejected')
    expect(result.entry).toBeNull()
    expect(commits[0]?.entry).toBeNull()
  })

  it('已审核草稿拒绝重复审核', async () => {
    await expect(
      reviewPostmortem(
        {
          draftId: 'draft-1',
          decision: 'approved',
          reviewer: '张三',
          applicableConditions: ['环境=测试']
        },
        { deps: deps({ getDraft: async () => draft({ status: 'approved' }) }) }
      )
    ).rejects.toThrow('不能重复审核')
  })
})

describe('listPostmortems', () => {
  it('按事件与状态过滤并返回摘要计数', async () => {
    const first = draft({ id: 'draft-1' })
    const second = draft({
      id: 'draft-2',
      eventId: 'event-2',
      status: 'approved',
      updatedAt: '2026-12-11T13:00:00.000Z'
    })
    const list = await listPostmortems(
      { eventId: 'event-1', status: 'draft' },
      { deps: deps({ listDrafts: async () => [second, first] }) }
    )
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      id: 'draft-1',
      eventId: 'event-1',
      factCount: first.facts.length,
      gapCount: first.gaps.length
    })
  })
})
