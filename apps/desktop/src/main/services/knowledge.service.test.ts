import { describe, expect, it, vi } from 'vitest'
import type { KnowledgeDocument, PostmortemKnowledgeEntry } from '../../shared/api'
import type { KnowledgeDeps } from './knowledge.service'
import {
  getKnowledgeDocument,
  importMarkdownKnowledge,
  listKnowledgeLibrary,
  removeKnowledgeDocument,
  searchKnowledge,
  updateKnowledgeMetadata
} from './knowledge.service'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')

const MARKDOWN = `---
title: MySQL 连接数排查
version: 1.2
env: prod
project: 订单系统
connections: 生产库
conditions: MySQL 8.0
maintainer: 李四
---
# 处理步骤
检查 max_connections 与连接池配置。
`

function entry(overrides: Partial<PostmortemKnowledgeEntry> = {}): PostmortemKnowledgeEntry {
  return {
    id: 'entry-1',
    draftId: 'draft-1',
    eventId: 'event-1',
    connectionId: 'conn-a',
    connectionName: '生产库',
    env: 'prod',
    title: '复盘：连接数耗尽',
    version: 1,
    status: 'active',
    applicableConditions: ['环境=生产', '连接=生产库', '项目=订单系统'],
    facts: ['连接数达到上限：max_connections=200'],
    followUps: ['补充连接池监控（monitoring）'],
    evidenceRefs: [],
    reviewer: '王五',
    reviewComment: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  }
}

function harness(overrides: Partial<KnowledgeDeps> = {}) {
  let documents: KnowledgeDocument[] = []
  const saveDocuments = vi.fn(async (items: KnowledgeDocument[]) => {
    documents = items
  })
  const deps: KnowledgeDeps = {
    listPostmortems: async () => [],
    listDocuments: async () => documents,
    saveDocuments,
    listConnections: async () => [{ id: 'conn-a', name: '生产库' }],
    now: () => NOW,
    randomId: () => 'generated-id',
    ...overrides
  }
  return {
    deps,
    saveDocuments,
    setDocuments: (items: KnowledgeDocument[]) => {
      documents = items
    },
    getDocuments: () => documents
  }
}

describe('importMarkdownKnowledge', () => {
  it('导入 Markdown 并解析连接与元数据', async () => {
    const h = harness()
    const result = await importMarkdownKnowledge(
      { fileName: 'mysql.md', sourcePath: '/tmp/mysql.md', content: MARKDOWN },
      { deps: h.deps }
    )
    expect(result.document).toMatchObject({
      id: 'generated-id',
      kind: 'markdown',
      title: 'MySQL 连接数排查',
      version: '1.2',
      env: 'prod',
      project: '订单系统',
      connectionIds: ['conn-a'],
      status: 'active'
    })
    expect(result.warnings).toEqual([])
    expect(h.getDocuments()).toHaveLength(1)
    expect(h.saveDocuments).toHaveBeenCalledTimes(1)
  })

  it('同一 sourcePath 再次导入时原地更新', async () => {
    const h = harness()
    await importMarkdownKnowledge(
      { fileName: 'mysql.md', sourcePath: '/tmp/mysql.md', content: MARKDOWN },
      { deps: h.deps }
    )
    const created = h.getDocuments()[0]

    const second = await importMarkdownKnowledge(
      {
        fileName: 'mysql.md',
        sourcePath: '/tmp/mysql.md',
        content: MARKDOWN.replace('连接池配置', '连接池与超时配置')
      },
      { deps: h.deps }
    )
    expect(h.getDocuments()).toHaveLength(1)
    expect(second.document.id).toBe(created.id)
    expect(h.getDocuments()[0].createdAt).toBe(created.createdAt)
    expect(h.getDocuments()[0].sections[0].content).toContain('超时配置')
  })

  it('未匹配的连接名称保留并提示', async () => {
    const h = harness()
    const result = await importMarkdownKnowledge(
      {
        fileName: 'redis.md',
        sourcePath: '/tmp/redis.md',
        content: MARKDOWN.replace('connections: 生产库', 'connections: 生产库，不存在的库')
      },
      { deps: h.deps }
    )
    expect(result.document.connectionNames).toEqual(['生产库', '不存在的库'])
    expect(result.warnings.join('')).toContain('未找到连接')
  })

  it('达到文档上限后拒绝新导入，但允许更新已有文件', async () => {
    const h = harness()
    await importMarkdownKnowledge(
      { fileName: 'mysql.md', sourcePath: '/tmp/mysql.md', content: MARKDOWN },
      { deps: h.deps }
    )
    const existing = h.getDocuments()[0]
    h.setDocuments(
      Array.from({ length: 100 }, (_, index) => ({
        ...existing,
        id: index === 0 ? existing.id : `md-${index}`,
        sourcePath: index === 0 ? existing.sourcePath : `/tmp/doc-${index}.md`
      }))
    )

    await expect(
      importMarkdownKnowledge(
        { fileName: 'new.md', sourcePath: '/tmp/new.md', content: MARKDOWN },
        { deps: h.deps }
      )
    ).rejects.toThrow('最多收录')

    await expect(
      importMarkdownKnowledge(
        { fileName: 'mysql.md', sourcePath: '/tmp/mysql.md', content: MARKDOWN },
        { deps: h.deps }
      )
    ).resolves.toBeTruthy()
  })

  it('拒绝非 Markdown 文件', async () => {
    const h = harness()
    await expect(
      importMarkdownKnowledge(
        { fileName: 'notes.txt', sourcePath: '/tmp/notes.txt', content: 'x' },
        { deps: h.deps }
      )
    ).rejects.toThrow('仅支持导入')
  })
})

describe('listKnowledgeLibrary', () => {
  it('聚合复盘与 Markdown 并返回来源状态', async () => {
    const h = harness({ listPostmortems: async () => [entry()] })
    await importMarkdownKnowledge(
      { fileName: 'mysql.md', sourcePath: '/tmp/mysql.md', content: MARKDOWN },
      { deps: h.deps }
    )
    const library = await listKnowledgeLibrary({}, { deps: h.deps })
    expect(library.totals.documents).toBe(2)
    expect(library.sourceStates.map((item) => [item.id, item.status, item.count])).toEqual([
      ['postmortem', 'ok', 1],
      ['markdown', 'ok', 1]
    ])
  })

  it('单一来源失败时显式标记并保留另一来源', async () => {
    const h = harness({
      listPostmortems: async () => {
        throw new Error('坏文件')
      }
    })
    await importMarkdownKnowledge(
      { fileName: 'mysql.md', sourcePath: '/tmp/mysql.md', content: MARKDOWN },
      { deps: h.deps }
    )
    const library = await listKnowledgeLibrary({}, { deps: h.deps })
    expect(library.totals.documents).toBe(1)
    expect(library.sourceStates[0]).toMatchObject({
      id: 'postmortem',
      status: 'failed',
      error: '坏文件'
    })
  })

  it('默认不显示历史版本，开启后显示', async () => {
    const h = harness({
      listPostmortems: async () => [entry({ status: 'superseded', version: 1 })]
    })
    expect((await listKnowledgeLibrary({}, { deps: h.deps })).documents).toHaveLength(0)
    expect(
      (await listKnowledgeLibrary({ includeHistory: true }, { deps: h.deps })).documents
    ).toHaveLength(1)
  })
})

describe('searchKnowledge', () => {
  it('合并来源并按 scope 裁剪', async () => {
    const h = harness({ listPostmortems: async () => [entry()] })
    await importMarkdownKnowledge(
      {
        fileName: 'global.md',
        sourcePath: '/tmp/global.md',
        content: MARKDOWN.replace('connections: 生产库', '')
      },
      { deps: h.deps }
    )

    const all = await searchKnowledge({ query: '连接数' }, { deps: h.deps })
    expect(all.hits).toHaveLength(2)

    const scoped = await searchKnowledge(
      { query: '连接数' },
      { deps: h.deps, scope: new Set(['conn-b']) }
    )
    expect(scoped.hits.map((item) => item.document.kind)).toEqual(['markdown'])
    expect(scoped.stats.excludedByScope).toBe(1)
    expect(scoped.scopeLimited).toBe(true)
  })

  it('显式连接超出 scope 时直接拒绝', async () => {
    const h = harness()
    await expect(
      searchKnowledge(
        { query: '连接数', connectionId: 'conn-a' },
        { deps: h.deps, scope: new Set(['conn-b']) }
      )
    ).rejects.toThrow('不在当前任务授权范围')
  })

  it('来源失败时仍返回另一来源的检索结果', async () => {
    const h = harness({
      listPostmortems: async () => {
        throw new Error('坏文件')
      }
    })
    await importMarkdownKnowledge(
      { fileName: 'mysql.md', sourcePath: '/tmp/mysql.md', content: MARKDOWN },
      { deps: h.deps }
    )
    const result = await searchKnowledge({ query: '连接数' }, { deps: h.deps })
    expect(result.hits).toHaveLength(1)
    expect(result.warnings.join('')).toContain('结果可能不完整')
  })
})

describe('getKnowledgeDocument', () => {
  it('返回章节并按 scope 拒绝范围外文档', async () => {
    const h = harness({ listPostmortems: async () => [entry()] })
    const document = await getKnowledgeDocument('pm:entry-1', { deps: h.deps })
    expect(document.sections[0].heading).toBe('已确认事实')

    await expect(
      getKnowledgeDocument('pm:entry-1', { deps: h.deps, scope: new Set(['conn-b']) })
    ).rejects.toThrow('不在当前任务授权范围')
  })

  it('文档不存在时报错', async () => {
    const h = harness()
    await expect(getKnowledgeDocument('missing', { deps: h.deps })).rejects.toThrow(
      '知识文档不存在'
    )
  })
})

describe('updateKnowledgeMetadata', () => {
  it('更新 Markdown 元数据并保留章节', async () => {
    const h = harness()
    await importMarkdownKnowledge(
      { fileName: 'mysql.md', sourcePath: '/tmp/mysql.md', content: MARKDOWN },
      { deps: h.deps }
    )
    const before = h.getDocuments()[0]

    const summary = await updateKnowledgeMetadata(
      {
        id: before.id,
        title: 'MySQL 连接数与超时排查',
        version: '2.0',
        env: 'test',
        project: '支付系统',
        connectionNames: ['生产库'],
        applicableConditions: ['MySQL 8.0', '仅测试'],
        maintainer: '王五',
        status: 'expired',
        expiresAt: '2027-01-01'
      },
      { deps: h.deps }
    )
    expect(summary).toMatchObject({
      title: 'MySQL 连接数与超时排查',
      version: '2.0',
      env: 'test',
      status: 'expired'
    })
    const updated = h.getDocuments()[0]
    expect(updated.sections).toEqual(before.sections)
    expect(updated.applicableConditions).toEqual(['MySQL 8.0', '仅测试'])
  })

  it('拒绝修改复盘条目', async () => {
    const h = harness({ listPostmortems: async () => [entry()] })
    await expect(
      updateKnowledgeMetadata(
        {
          id: 'pm:entry-1',
          title: '复盘',
          version: 'v1',
          env: 'prod',
          project: '',
          connectionNames: [],
          applicableConditions: [],
          maintainer: '王五',
          status: 'active',
          expiresAt: null
        },
        { deps: h.deps }
      )
    ).rejects.toThrow('复盘知识条目不可编辑')
  })
})

describe('removeKnowledgeDocument', () => {
  it('删除 Markdown 文档', async () => {
    const h = harness()
    await importMarkdownKnowledge(
      { fileName: 'mysql.md', sourcePath: '/tmp/mysql.md', content: MARKDOWN },
      { deps: h.deps }
    )
    await removeKnowledgeDocument(h.getDocuments()[0].id, { deps: h.deps })
    expect(h.getDocuments()).toHaveLength(0)
  })

  it('拒绝删除复盘条目与不存在的文档', async () => {
    const h = harness({ listPostmortems: async () => [entry()] })
    await expect(removeKnowledgeDocument('pm:entry-1', { deps: h.deps })).rejects.toThrow(
      '由故障复盘管理'
    )
    await expect(removeKnowledgeDocument('missing', { deps: h.deps })).rejects.toThrow(
      'Markdown 文档不存在'
    )
  })
})
