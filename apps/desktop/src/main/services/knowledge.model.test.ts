import { describe, expect, it } from 'vitest'
import type {
  KnowledgeDocument,
  KnowledgeSection,
  PostmortemKnowledgeEntry
} from '../../shared/api'
import {
  buildKnowledgeLibrary,
  buildMarkdownKnowledgeDocument,
  buildPostmortemKnowledgeDocument,
  normalizeKnowledgeMetadataInput,
  normalizeKnowledgeSearchInput,
  parseMarkdownKnowledge,
  searchKnowledgeDocuments,
  tokenizeKnowledgeQuery,
  toKnowledgeDocumentSummary
} from './knowledge.model'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')
const OLDER = '2026-12-01T00:00:00.000Z'

function section(heading: string, content: string, level = 1): KnowledgeSection {
  return { id: `s-${heading}`, level, heading, content }
}

function doc(
  overrides: Partial<KnowledgeDocument> & {
    id: string
    title: string
    sections?: KnowledgeSection[]
  }
): KnowledgeDocument {
  const { sections, ...rest } = overrides
  return {
    kind: 'markdown',
    version: '1.0',
    env: null,
    project: null,
    connectionIds: [],
    connectionNames: [],
    applicableConditions: [],
    maintainer: '张三',
    status: 'active',
    expiresAt: null,
    sourceRef: `/docs/${overrides.id}.md`,
    sourcePath: `/docs/${overrides.id}.md`,
    createdAt: OLDER,
    updatedAt: OLDER,
    ...rest,
    sections: sections ?? [section('正文', '默认内容')]
  }
}

function search(
  documents: KnowledgeDocument[],
  input: Partial<Parameters<typeof normalizeKnowledgeSearchInput>[0]> = {},
  options: {
    scope?: ReadonlySet<string> | null
    sourceStates?: Parameters<typeof searchKnowledgeDocuments>[2]['sourceStates']
  } = {}
) {
  const normalized = normalizeKnowledgeSearchInput({ query: '连接数', ...input })
  const scope = options.scope === undefined ? null : options.scope
  return searchKnowledgeDocuments(documents, normalized, {
    now: NOW,
    scope,
    sourceStates: options.sourceStates ?? [],
    scopeLimited: scope !== null
  })
}

describe('parseMarkdownKnowledge', () => {
  it('解析英文 frontmatter 与章节层级', () => {
    const parsed = parseMarkdownKnowledge({
      fileName: 'mysql.md',
      now: NOW,
      content: `---
title: MySQL 连接数排查
version: 2.1
env: prod
project: 订单系统
connections: 生产数据库, 生产从库
conditions: MySQL 8.0, 仅查看从库
maintainer: 李四
expiresAt: 2027-01-01
---
# 排查步骤
先确认连接来源。

## 查看连接数
show processlist;
`
    })
    expect(parsed.metadata).toMatchObject({
      title: 'MySQL 连接数排查',
      version: '2.1',
      env: 'prod',
      project: '订单系统',
      connectionNames: ['生产数据库', '生产从库'],
      applicableConditions: ['MySQL 8.0', '仅查看从库'],
      maintainer: '李四',
      status: 'active'
    })
    expect(parsed.metadata.expiresAt).toBe('2027-01-01T23:59:59.999Z')
    expect(parsed.sections.map((item) => item.heading)).toEqual([
      '排查步骤',
      '排查步骤 / 查看连接数'
    ])
    expect(parsed.sections[0].content).toContain('先确认连接来源')
    expect(parsed.sections[1].content).toContain('show processlist')
  })

  it('支持中文键名并忽略非法有效期', () => {
    const parsed = parseMarkdownKnowledge({
      fileName: 'redis.md',
      now: NOW,
      content: `---
标题: Redis 连接排查
版本: 1.3
环境: 通用
状态: 过期
有效期: 不是日期
---
正文内容
`
    })
    expect(parsed.metadata.title).toBe('Redis 连接排查')
    expect(parsed.metadata.env).toBeNull()
    expect(parsed.metadata.status).toBe('expired')
    expect(parsed.metadata.expiresAt).toBeNull()
    expect(parsed.warnings.join('')).toContain('有效期无法解析')
    expect(parsed.sections[0]).toMatchObject({ heading: '正文', content: '正文内容' })
  })

  it('无 frontmatter 时使用文件名并在非法环境值时给出警告', () => {
    const parsed = parseMarkdownKnowledge({
      fileName: 'nginx-handbook.md',
      now: NOW,
      content: '普通正文：检查 upstream。'
    })
    expect(parsed.metadata.title).toBe('nginx-handbook')
    expect(parsed.metadata.version).toBe('1.0')
    expect(parsed.metadata.maintainer).toBe('未填写')
    expect(parsed.sections[0].content).toContain('检查 upstream')
  })

  it('代码块内的 # 注释不拆分为章节', () => {
    const parsed = parseMarkdownKnowledge({
      fileName: 'shell.md',
      now: NOW,
      content: `# 排查
\`\`\`bash
# 这不是标题
echo ok
\`\`\`
## 结论
已完成
`
    })
    expect(parsed.sections.map((item) => item.heading)).toEqual(['排查', '排查 / 结论'])
    expect(parsed.sections[0].content).toContain('# 这不是标题')
  })

  it('拒绝空正文', () => {
    expect(() =>
      parseMarkdownKnowledge({
        fileName: 'empty.md',
        now: NOW,
        content: '---\ntitle: 空文档\n---\n'
      })
    ).toThrow('没有可索引的正文')
  })
})

describe('tokenizeKnowledgeQuery', () => {
  it('中文生成二元组与完整片段，拉丁词按词切分', () => {
    const terms = tokenizeKnowledgeQuery('MySQL 连接数过高')
    expect(terms).toContain('mysql')
    expect(terms).toContain('连接数过高')
    expect(terms).toContain('连接')
    expect(terms).toContain('接数')
    expect(new Set(terms).size).toBe(terms.length)
  })
})

describe('buildPostmortemKnowledgeDocument', () => {
  it('映射版本、项目、状态与章节', () => {
    const entry: PostmortemKnowledgeEntry = {
      id: 'entry-1',
      draftId: 'draft-1',
      eventId: 'event-1',
      connectionId: 'conn-a',
      connectionName: '生产库',
      env: 'prod',
      title: '复盘：连接数耗尽',
      version: 2,
      status: 'active',
      applicableConditions: ['环境=生产', '连接=生产库', '项目=订单系统'],
      facts: ['连接数达到上限：max_connections=200'],
      followUps: ['补充连接池监控（monitoring）'],
      evidenceRefs: [
        { type: 'fault-event', id: 'event-1', label: '故障事件', at: OLDER }
      ],
      reviewer: '王五',
      reviewComment: '确认',
      createdAt: OLDER,
      updatedAt: OLDER
    }
    const document = buildPostmortemKnowledgeDocument(entry)
    expect(document.id).toBe('pm:entry-1')
    expect(document.version).toBe('2')
    expect(document.project).toBe('订单系统')
    expect(document.connectionIds).toEqual(['conn-a'])
    expect(document.sourceRef).toBe('event-1')
    expect(document.maintainer).toBe('王五')
    expect(document.sections.map((item) => item.heading)).toEqual([
      '已确认事实',
      '后续检查项',
      '适用条件',
      '证据引用'
    ])
  })

  it('superseded 条目保持历史状态', () => {
    const entry = {
      id: 'entry-2',
      draftId: 'draft-2',
      eventId: 'event-2',
      connectionId: 'conn-a',
      connectionName: '生产库',
      env: 'prod',
      title: '复盘：旧版本',
      version: 1,
      status: 'superseded',
      applicableConditions: ['环境=生产'],
      facts: ['旧事实'],
      followUps: [],
      evidenceRefs: [],
      reviewer: '王五',
      reviewComment: '',
      createdAt: OLDER,
      updatedAt: OLDER
    } satisfies PostmortemKnowledgeEntry
    expect(buildPostmortemKnowledgeDocument(entry).status).toBe('superseded')
  })
})

describe('searchKnowledgeDocuments', () => {
  const titleHit = doc({
    id: 'title-hit',
    title: 'MySQL 连接数排查',
    sections: [section('处理步骤', '调整 max_connections 并重启。')]
  })
  const bodyHit = doc({
    id: 'body-hit',
    title: '数据库巡检',
    sections: [section('检查项', '观察连接数是否持续升高。')]
  })

  it('标题命中优先于正文命中，并生成片段', () => {
    const result = search([bodyHit, titleHit], { query: '连接数' })
    expect(result.status).toBe('ok')
    expect(result.hits.map((item) => item.document.id)).toEqual(['title-hit', 'body-hit'])
    expect(result.hits[0].citations[0].snippet).toContain('max_connections')
  })

  it('按环境过滤，通用文档保留', () => {
    const prod = doc({ id: 'prod', title: '生产连接', env: 'prod' })
    const test = doc({ id: 'test', title: '测试连接', env: 'test' })
    const common = doc({ id: 'common', title: '通用连接', env: null })
    const result = search([prod, test, common], { query: '连接', env: 'prod' })
    expect(result.hits.map((item) => item.document.id).sort()).toEqual(['common', 'prod'])
    expect(result.stats.excludedByApplicability).toBe(1)
  })

  it('按连接、项目、版本与适用条件过滤', () => {
    const matched = doc({
      id: 'matched',
      title: '连接排查',
      project: '订单系统',
      version: '2.4',
      connectionIds: ['conn-a'],
      connectionNames: ['生产库'],
      applicableConditions: ['仅适用于从库']
    })
    const other = doc({
      id: 'other',
      title: '连接排查',
      project: '支付系统',
      version: '1.0',
      connectionIds: ['conn-b'],
      connectionNames: ['测试库'],
      applicableConditions: ['仅适用于主库']
    })
    const result = search([matched, other], {
      query: '连接',
      connectionId: 'conn-a',
      project: '订单系统',
      version: '2.',
      condition: '从库'
    })
    expect(result.hits.map((item) => item.document.id)).toEqual(['matched'])
    expect(result.hits[0].applicability.status).toBe('match')
  })

  it('scope 外文档被排除，未绑定连接的通用文档保留', () => {
    const scoped = doc({
      id: 'scoped',
      title: '连接排查',
      connectionIds: ['conn-a'],
      connectionNames: ['生产库']
    })
    const outside = doc({
      id: 'outside',
      title: '连接排查',
      connectionIds: ['conn-b'],
      connectionNames: ['测试库']
    })
    const global = doc({ id: 'global', title: '连接通用手册' })
    const result = search([scoped, outside, global], { query: '连接' }, {
      scope: new Set(['conn-a'])
    })
    expect(result.hits.map((item) => item.document.id).sort()).toEqual(['global', 'scoped'])
    expect(result.stats.excludedByScope).toBe(1)
    expect(result.warnings.join('')).toContain('作用域')
    expect(result.scopeLimited).toBe(true)
  })

  it('过期文档仍命中但标记，全部过期时状态为 stale-only', () => {
    const expired = doc({
      id: 'expired',
      title: '连接数排查',
      expiresAt: '2026-12-01T00:00:00.000Z'
    })
    const result = search([expired], { query: '连接数' })
    expect(result.status).toBe('stale-only')
    expect(result.hits[0].document.status).toBe('expired')
    expect(result.hits[0].warnings.join('')).toContain('已过期')
    expect(result.warnings.join('')).toContain('执行方案')
  })

  it('历史版本默认排除，开启后可检索', () => {
    const history = doc({ id: 'history', title: '连接数旧版', status: 'superseded' })
    const hidden = search([history], { query: '连接数' })
    expect(hidden.status).toBe('no-match')
    expect(hidden.stats.excludedByHistory).toBe(1)

    const shown = search([history], { query: '连接数', includeHistory: true })
    expect(shown.status).toBe('stale-only')
    expect(shown.hits[0].document.status).toBe('superseded')
  })

  it('无匹配时返回 no-match 与提示', () => {
    const result = search([titleHit], { query: 'Kubernetes 探针' })
    expect(result.status).toBe('no-match')
    expect(result.hits).toEqual([])
    expect(result.warnings.join('')).toContain('未在已索引资料中找到匹配内容')
  })

  it('同名同范围多个有效版本时提示冲突', () => {
    const first = doc({
      id: 'v1',
      title: '连接数排查',
      version: '1.0',
      sections: [section('步骤', '连接数排查 v1')]
    })
    const second = doc({
      id: 'v2',
      title: '连接数排查',
      version: '2.0',
      sections: [section('步骤', '连接数排查 v2')]
    })
    const result = search([first, second], { query: '连接数' })
    expect(result.conflicts).toHaveLength(1)
    expect(result.conflicts[0].versions.sort()).toEqual(['1.0', '2.0'])
    expect(result.warnings.join('')).toContain('资料冲突')
  })

  it('限制返回数量并统计总命中', () => {
    const documents = Array.from({ length: 4 }, (_, index) =>
      doc({ id: `doc-${index}`, title: `连接数排查 ${index}` })
    )
    const result = search(documents, { query: '连接数', limit: 2 })
    expect(result.hits).toHaveLength(2)
    expect(result.stats.matchedDocuments).toBe(4)
    expect(result.warnings.join('')).toContain('只返回得分最高的 2 份')
  })

  it('来源失败时给出结果可能不完整的提示', () => {
    const result = search([titleHit], { query: '连接数' }, {
      sourceStates: [
        { id: 'postmortem', status: 'failed', count: 0, detail: '已审核复盘读取失败', error: '坏文件' }
      ]
    })
    expect(result.warnings.join('')).toContain('结果可能不完整')
  })

  it('没有上下文时适用范围标记为待确认', () => {
    const scoped = doc({
      id: 'scoped',
      title: '连接数排查',
      env: 'prod',
      connectionIds: ['conn-a'],
      connectionNames: ['生产库']
    })
    const result = search([scoped], { query: '连接数' })
    expect(result.hits[0].applicability.status).toBe('unknown')
    expect(result.hits[0].applicability.reasons.join('')).toContain('未指定当前环境')
  })
})

describe('buildKnowledgeLibrary', () => {
  it('默认隐藏历史版本并统计有效/过期数量', () => {
    const active = doc({ id: 'active', title: '有效' })
    const expired = doc({
      id: 'expired',
      title: '过期',
      expiresAt: '2026-12-01T00:00:00.000Z'
    })
    const history = doc({ id: 'history', title: '历史', status: 'superseded' })
    const library = buildKnowledgeLibrary({
      documents: [active, expired, history],
      includeHistory: false,
      scope: null,
      now: NOW,
      sourceStates: []
    })
    expect(library.documents).toHaveLength(2)
    expect(library.totals).toMatchObject({ documents: 2, active: 1, expired: 1, superseded: 0 })
  })

  it('摘要使用生效状态与章节数', () => {
    const expired = doc({
      id: 'expired',
      title: '过期',
      expiresAt: '2026-12-01T00:00:00.000Z',
      sections: [section('A', '1'), section('B', '2')]
    })
    const summary = toKnowledgeDocumentSummary(expired, NOW)
    expect(summary.status).toBe('expired')
    expect(summary.sectionCount).toBe(2)
  })
})

describe('normalizeKnowledgeMetadataInput', () => {
  it('校验必填字段与有效期', () => {
    expect(() =>
      normalizeKnowledgeMetadataInput({
        id: 'doc',
        title: '标题',
        version: '1.0',
        env: 'prod',
        project: '',
        connectionNames: [],
        applicableConditions: [],
        maintainer: '',
        status: 'active',
        expiresAt: null
      })
    ).toThrow('维护人不能为空')

    expect(() =>
      normalizeKnowledgeMetadataInput({
        id: 'doc',
        title: '标题',
        version: '1.0',
        env: null,
        project: '',
        connectionNames: [],
        applicableConditions: [],
        maintainer: '张三',
        status: 'active',
        expiresAt: '2027-02-30'
      })
    ).toThrow('有效期格式无效')
  })
})

describe('buildMarkdownKnowledgeDocument', () => {
  it('按名称解析连接 ID，未匹配名称保留', () => {
    const parsed = parseMarkdownKnowledge({
      fileName: 'handbook.md',
      now: NOW,
      content: `---
title: 手册
connections: 生产库, 测试库
---
正文连接说明
`
    })
    const document = buildMarkdownKnowledgeDocument({
      id: 'md-1',
      metadata: parsed.metadata,
      sections: parsed.sections,
      sourcePath: '/tmp/handbook.md',
      connections: [{ id: 'conn-a', name: '生产库' }],
      createdAt: OLDER,
      updatedAt: OLDER
    })
    expect(document.connectionIds).toEqual(['conn-a'])
    expect(document.connectionNames).toEqual(['生产库', '测试库'])
  })
})
