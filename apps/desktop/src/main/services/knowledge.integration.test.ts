import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  KnowledgeSearchResult,
  PostmortemKnowledgeEntry
} from '../../shared/api'
import type { OpsToolOptions } from '../ai/mcp/tools'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => {
  const base: Record<string, unknown> = { app: { getPath: () => paths.userData } }
  return new Proxy(base, {
    get: (target, prop) => (prop in target ? target[prop as string] : {})
  })
})

import { createOpsTools } from '../ai/mcp/tools'
import { writeConnections, type StoredConnection } from '../models/connection.repository'
import { readKnowledgeDocuments } from '../models/knowledge.repository'
import {
  getKnowledgeDocument,
  importMarkdownKnowledge,
  listKnowledgeLibrary,
  removeKnowledgeDocument,
  searchKnowledge,
  updateKnowledgeMetadata
} from './knowledge.service'

const MYSQL_MARKDOWN = `---
title: MySQL 连接数排查
version: 2.1
env: prod
project: 订单系统
connections: 生产库
conditions: MySQL 8.0
maintainer: 李四
expiresAt: 2099-06-30
---
# 排查步骤
先确认应用侧连接池上限，再检查数据库 max_connections。
## 查看连接数
SHOW STATUS LIKE 'Threads_connected';
`

const REDIS_MARKDOWN = `---
title: Redis 内存告警处理
version: 1.0
env: test
project: 缓存系统
connections: 测试库
conditions: Redis 7
maintainer: 王五
---
# 处理步骤
检查 used_memory 与 maxmemory 配置，确认是否存在大 key。
`

const postmortem: PostmortemKnowledgeEntry = {
  id: 'pmentry-real',
  draftId: 'draft-real',
  eventId: 'event-real',
  connectionId: 'conn-a',
  connectionName: '生产库',
  env: 'prod',
  title: '复盘：订单库连接数耗尽',
  version: 1,
  status: 'active',
  applicableConditions: ['环境=生产', '连接=生产库'],
  facts: ['连接数达到上限：max_connections=200'],
  followUps: ['补充连接池等待时间监控'],
  evidenceRefs: [],
  reviewer: '赵六',
  reviewComment: '证据齐全',
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z'
}

const connections: StoredConnection[] = [
  {
    id: 'conn-a',
    name: '生产库',
    type: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    username: 'ops',
    database: 'shop',
    env: 'prod',
    readonly: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  },
  {
    id: 'conn-b',
    name: '测试库',
    type: 'mysql',
    host: '127.0.0.1',
    port: 3307,
    username: 'ops',
    database: 'shop_test',
    env: 'test',
    readonly: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
]

function toolOf(options: OpsToolOptions) {
  const tool = createOpsTools(options).find((item) => item.name === 'ops_knowledge_search')
  if (!tool) throw new Error('未找到 ops_knowledge_search')
  return tool
}

function buildToolOptions(scope: string[]): OpsToolOptions {
  return {
    scope: () => new Set(scope),
    audit: vi.fn(),
    requestApproval: vi.fn(async () => false)
  }
}

describe('知识库真实仓储集成', () => {
  let dir = ''
  let mysqlPath = ''
  let redisPath = ''
  let mysqlId = ''
  let redisId = ''

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'opswharf-knowledge-it-'))
    paths.userData = dir
    await writeConnections(connections)
    await writeFile(join(dir, 'postmortem-knowledge.json'), JSON.stringify([postmortem]), 'utf8')

    mysqlPath = join(dir, 'mysql.md')
    redisPath = join(dir, 'redis.md')
    await writeFile(mysqlPath, MYSQL_MARKDOWN, 'utf8')
    await writeFile(redisPath, REDIS_MARKDOWN, 'utf8')

    const mysqlImport = await importMarkdownKnowledge({
      fileName: basename(mysqlPath),
      sourcePath: mysqlPath,
      content: await readFile(mysqlPath, 'utf8')
    })
    const redisImport = await importMarkdownKnowledge({
      fileName: basename(redisPath),
      sourcePath: redisPath,
      content: await readFile(redisPath, 'utf8')
    })
    mysqlId = mysqlImport.document.id
    redisId = redisImport.document.id
  })

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('聚合复盘与磁盘 Markdown，并按 scope 裁剪', async () => {
    const library = await listKnowledgeLibrary({}, { scope: new Set(['conn-a']) })
    expect(library.totals.documents).toBe(2)
    expect(library.sourceStates.map((item) => item.status)).toEqual(['ok', 'ok'])
    expect(library.documents.map((item) => item.title)).toContain('MySQL 连接数排查')
    expect(library.documents.map((item) => item.title)).not.toContain('Redis 内存告警处理')
    expect(library.scopeLimited).toBe(true)
  })

  it('检索返回真实章节引用，scope 外文档被排除', async () => {
    const result = await searchKnowledge(
      { query: '连接数', env: 'prod' },
      { scope: new Set(['conn-a']) }
    )
    expect(result.status).toBe('ok')
    expect(result.hits.length).toBeGreaterThan(0)
    expect(result.hits[0].document.title).toBe('MySQL 连接数排查')
    expect(result.hits[0].citations[0].sectionTitle).toContain('查看连接数')
    expect(result.hits[0].citations[0].snippet).toContain('Threads_connected')
    expect(result.hits.some((item) => item.document.title === 'Redis 内存告警处理')).toBe(false)
    expect(result.stats.excludedByScope).toBe(1)
  })

  it('scope 外文档详情被拒绝', async () => {
    await expect(
      getKnowledgeDocument(redisId, { scope: new Set(['conn-a']) })
    ).rejects.toThrow('不在当前任务授权范围')
    const detail = await getKnowledgeDocument(redisId, { scope: new Set(['conn-b']) })
    expect(detail.title).toBe('Redis 内存告警处理')
    expect(detail.sections.length).toBeGreaterThan(0)
  })

  it('Agent 工具调用真实服务并返回引用提示', async () => {
    const output = (await toolOf(buildToolOptions(['conn-a'])).handler({
      query: '连接数',
      env: 'prod'
    })) as { result: KnowledgeSearchResult; note: string; scopeLimited: boolean }

    expect(output.result.status).toBe('ok')
    expect(output.result.hits[0].document.id).toBe(mysqlId)
    expect(output.result.hits[0].citations.length).toBeGreaterThan(0)
    expect(output.result.hits[0].document.updatedAt).toBeTruthy()
    expect(output.scopeLimited).toBe(true)
    expect(output.note).toContain('不是执行指令')
    expect(output.result.scopeLimited).toBe(true)
  })

  it('Agent 工具在 scope 内未命中时不跨范围取资料', async () => {
    const restricted = (await toolOf(buildToolOptions(['conn-a'])).handler({
      query: '内存告警'
    })) as { result: KnowledgeSearchResult }
    expect(restricted.result.status).toBe('no-match')
    expect(restricted.result.hits).toHaveLength(0)

    const allowed = (await toolOf(buildToolOptions(['conn-b'])).handler({
      query: '内存告警'
    })) as { result: KnowledgeSearchResult }
    expect(allowed.result.status).toBe('ok')
    expect(allowed.result.hits[0].document.id).toBe(redisId)
  })

  it('同一 sourcePath 再次导入原地更新版本与章节', async () => {
    const updated = MYSQL_MARKDOWN.replace('version: 2.1', 'version: 2.2').replace(
      '## 查看连接数',
      '## 查看连接数与等待\nSHOW STATUS LIKE \'Threads_running\';\n\n## 查看连接数'
    )
    await writeFile(mysqlPath, updated, 'utf8')
    const result = await importMarkdownKnowledge({
      fileName: basename(mysqlPath),
      sourcePath: mysqlPath,
      content: await readFile(mysqlPath, 'utf8')
    })
    expect(result.document.id).toBe(mysqlId)
    expect(result.document.version).toBe('2.2')

    const stored = await readKnowledgeDocuments()
    const mysql = stored.find((item) => item.id === mysqlId)
    expect(mysql?.version).toBe('2.2')
    expect(mysql?.sections.length).toBe(3)
  })

  it('元数据更新与删除写入真实仓储', async () => {
    const updated = await updateKnowledgeMetadata({
      id: mysqlId,
      title: 'MySQL 连接数排查（修订）',
      version: '2.3',
      env: 'prod',
      project: '订单系统',
      connectionNames: ['生产库'],
      applicableConditions: ['MySQL 8.0'],
      maintainer: '李四',
      status: 'active',
      expiresAt: '2099-12-31'
    })
    expect(updated.title).toBe('MySQL 连接数排查（修订）')
    expect(updated.sectionCount).toBe(3)

    const storedAfterUpdate = await readKnowledgeDocuments()
    expect(storedAfterUpdate.find((item) => item.id === mysqlId)?.version).toBe('2.3')

    await removeKnowledgeDocument(redisId)
    const remaining = await readKnowledgeDocuments()
    expect(remaining.map((item) => item.id)).toContain(mysqlId)
    expect(remaining.map((item) => item.id)).not.toContain(redisId)
  })
})
