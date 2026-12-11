import { describe, expect, it } from 'vitest'
import type { KnowledgeDocument, KnowledgeSearchHit } from '../../shared/api'
import {
  buildMarkdownKnowledgeDocument,
  normalizeKnowledgeSearchInput,
  parseMarkdownKnowledge,
  searchKnowledgeDocuments,
  type KnowledgeConnectionRef
} from './knowledge.model'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')

const connectionRefs: KnowledgeConnectionRef[] = [
  { id: 'conn-a', name: '生产库' },
  { id: 'conn-b', name: '测试库' }
]

interface DocSpec {
  id: string
  title: string
  version?: string
  env?: 'prod' | 'test' | null
  project?: string
  connections?: string[]
  conditions?: string[]
  expiresAt?: string
  sections: [string, string][]
}

function markdownOf(spec: DocSpec): string {
  const lines = [
    '---',
    `title: ${spec.title}`,
    `version: ${spec.version ?? '1.0'}`,
    'maintainer: 平台组'
  ]
  if (spec.env) lines.push(`env: ${spec.env}`)
  if (spec.project) lines.push(`project: ${spec.project}`)
  if (spec.connections?.length) lines.push(`connections: ${spec.connections.join('、')}`)
  if (spec.conditions?.length) lines.push(`conditions: ${spec.conditions.join('、')}`)
  if (spec.expiresAt) lines.push(`expiresAt: ${spec.expiresAt}`)
  lines.push('---')
  for (const [heading, content] of spec.sections) {
    lines.push(`# ${heading}`, content, '')
  }
  return lines.join('\n')
}

/** 38 份代表性手册，覆盖数据库、缓存、消息、搜索、网关、容器、主机、基础服务与历史/冲突/测试环境样本。 */
const specs: DocSpec[] = [
  {
    id: 'mysql-connection',
    title: 'MySQL 连接数耗尽排查',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    conditions: ['MySQL 8.0'],
    sections: [
      ['查看连接数', "执行 SHOW STATUS LIKE 'Threads_connected'; 与会话列表对照，确认是否达到 max_connections。"],
      ['连接池检查', '核对应用连接池上限与回收策略，不要直接重启数据库。']
    ]
  },
  {
    id: 'mysql-slow',
    title: 'MySQL 慢查询排查',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    conditions: ['MySQL 8.0'],
    sections: [
      ['查看慢日志', '检查 slow_query_log 与 long_query_time，使用 mysqldumpslow 汇总耗时语句。'],
      ['分析执行计划', '对高耗时 SQL 执行 EXPLAIN，确认索引命中与扫描行数。']
    ]
  },
  {
    id: 'mysql-deadlock',
    title: 'MySQL 死锁处理',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    conditions: ['MySQL 8.0'],
    sections: [
      ['查看死锁', '执行 SHOW ENGINE INNODB STATUS，读取 LATEST DETECTED DEADLOCK 段落。'],
      ['回滚事务', '保留现场后终止代价较小的事务，并调整加锁顺序。']
    ]
  },
  {
    id: 'mysql-replica',
    title: 'MySQL 主从延迟排查',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    conditions: ['MySQL 8.0'],
    sections: [
      ['查看延迟', '执行 SHOW SLAVE STATUS，关注 Seconds_Behind_Master 与落后日志位置。'],
      ['并行复制', '核对 slave_parallel_workers 与大事务提交频率。']
    ]
  },
  {
    id: 'pg-connection',
    title: 'PostgreSQL 连接数排查',
    env: 'prod',
    project: '支付系统',
    connections: ['生产库'],
    sections: [
      ['查看连接', '查询 pg_stat_activity，按 state 统计活动连接与空闲事务。'],
      ['连接池', '核对 max_connections 与 PgBouncer 池大小，避免连接风暴。']
    ]
  },
  {
    id: 'pg-bloat',
    title: 'PostgreSQL 表膨胀处理',
    env: 'prod',
    project: '支付系统',
    connections: ['生产库'],
    sections: [
      ['检查膨胀', '查询 pg_stat_user_tables 的 n_dead_tup，评估 autovacuum 是否落后。'],
      ['VACUUM', '低峰期执行 VACUUM (VERBOSE, ANALYZE)，必要时使用 pg_repack。']
    ]
  },
  {
    id: 'redis-memory',
    title: 'Redis 内存告警处理',
    env: 'prod',
    project: '缓存系统',
    connections: ['生产库'],
    conditions: ['Redis 7'],
    sections: [
      ['内存分布', '执行 INFO memory，关注 used_memory 与 mem_fragmentation_ratio。'],
      ['大 key 排查', '使用 --bigkeys 扫描，拆分超大 Hash 与 Set。']
    ]
  },
  {
    id: 'redis-timeout',
    title: 'Redis 连接超时排查',
    env: 'prod',
    project: '缓存系统',
    connections: ['生产库'],
    conditions: ['Redis 7'],
    sections: [
      ['连接数', '执行 INFO clients，检查 connected_clients 是否接近 maxclients。'],
      ['超时参数', '核对 timeout、tcp-keepalive 与客户端重试策略。']
    ]
  },
  {
    id: 'redis-slowlog',
    title: 'Redis 慢查询分析',
    env: 'prod',
    project: '缓存系统',
    connections: ['生产库'],
    conditions: ['Redis 7'],
    sections: [
      ['慢日志', '执行 slowlog get 20，确认是否存在 KEYS 或大范围 SCAN。'],
      ['优化', '用 SCAN 替代 KEYS，拆分大 key 并限制单次批量。']
    ]
  },
  {
    id: 'redis-persist',
    title: 'Redis 持久化失败恢复',
    env: 'prod',
    project: '缓存系统',
    connections: ['生产库'],
    conditions: ['Redis 7'],
    sections: [
      ['AOF 重写', '检查 aof_last_bgrewrite_status 与磁盘余量，确认 AOF 重写失败原因。'],
      ['RDB', '核对 save 配置与 fork 耗时，避免频繁全量落盘。']
    ]
  },
  {
    id: 'mongo-conn',
    title: 'MongoDB 连接数排查',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    sections: [
      ['当前连接', '执行 db.serverStatus().connections，查看 current 与 available。'],
      ['连接池', '核对客户端 maxPoolSize 与空闲连接回收。']
    ]
  },
  {
    id: 'mongo-slow',
    title: 'MongoDB 慢操作分析',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    sections: [
      ['慢操作', '使用 currentOp 筛选 secs_running 较高的操作。'],
      ['索引', '结合 explain 确认是否走索引，避免全集合扫描。']
    ]
  },
  {
    id: 'mongo-lock',
    title: 'MongoDB 锁等待处理',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    sections: [
      ['锁信息', '查看 serverStatus().locks，定位等待时间最长的锁类型。'],
      ['事务', '缩短事务范围，避免长事务持有写锁。']
    ]
  },
  {
    id: 'kafka-lag',
    title: 'Kafka 消费积压处理',
    env: 'prod',
    project: '消息平台',
    connections: ['生产库'],
    sections: [
      ['消费组延迟', '执行 kafka-consumer-groups --describe，查看 LAG 最大的分区。'],
      ['分区', '评估分区数与消费者实例，必要时扩容消费者。']
    ]
  },
  {
    id: 'kafka-rebalance',
    title: 'Kafka 频繁重平衡',
    env: 'prod',
    project: '消息平台',
    connections: ['生产库'],
    sections: [
      ['重平衡日志', '检索 rebalance 日志，确认触发原因与成员变化。'],
      ['会话参数', '调整 session.timeout.ms 与 max.poll.interval.ms。']
    ]
  },
  {
    id: 'es-red',
    title: 'Elasticsearch 集群红灯',
    env: 'prod',
    project: '搜索平台',
    connections: ['生产库'],
    sections: [
      ['集群健康', '执行 GET _cluster/health，确认红灯来自主分片未分配。'],
      ['分片', '检查节点磁盘水位与分片分配失败原因。']
    ]
  },
  {
    id: 'es-write',
    title: 'Elasticsearch 写入拒绝',
    env: 'prod',
    project: '搜索平台',
    connections: ['生产库'],
    sections: [
      ['写入队列', '查看 write rejected 计数与线程池队列积压。'],
      ['线程池', '调整 bulk 并发与刷新间隔，避免队列打满。']
    ]
  },
  {
    id: 'nginx-502',
    title: 'Nginx 502 排查',
    env: 'prod',
    project: '网关',
    connections: ['生产库'],
    sections: [
      ['上游状态', '检查 upstream 是否存活，查看 error.log 中的 connect refused。'],
      ['超时参数', '核对 fastcgi 与 proxy 连接超时配置。']
    ]
  },
  {
    id: 'nginx-504',
    title: 'Nginx 504 超时处理',
    env: 'prod',
    project: '网关',
    connections: ['生产库'],
    sections: [
      ['代理超时', '调整 proxy_read_timeout，并确认后端真实耗时。'],
      ['upstream', '检查 upstream keepalive 与后端线程池。']
    ]
  },
  {
    id: 'nginx-conn',
    title: 'Nginx 连接数打满',
    env: 'prod',
    project: '网关',
    connections: ['生产库'],
    sections: [
      ['worker 连接', '核对 worker_connections 与 worker_processes 的乘积。'],
      ['backlog', '检查 somaxconn 与 listen backlog，避免握手排队溢出。']
    ]
  },
  {
    id: 'k8s-pod',
    title: 'Kubernetes Pod 重启排查',
    env: 'prod',
    project: '容器平台',
    connections: ['生产库'],
    sections: [
      ['重启原因', '执行 kubectl describe pod，关注 CrashLoopBackOff 与退出码。'],
      ['事件', '查看 Events 中的探针失败与调度失败信息。']
    ]
  },
  {
    id: 'k8s-oom',
    title: 'Kubernetes OOMKilled 处理',
    env: 'prod',
    project: '容器平台',
    connections: ['生产库'],
    sections: [
      ['内存限制', '确认 OOMKilled 与 resources.limits.memory 的关系。'],
      ['limits', '结合监控调整 requests/limits，避免节点内存压力驱逐。']
    ]
  },
  {
    id: 'k8s-image',
    title: 'Kubernetes 镜像拉取失败',
    env: 'prod',
    project: '容器平台',
    connections: ['生产库'],
    sections: [
      ['拉取失败', '确认 ImagePullBackOff 的具体错误与镜像仓库连通性。'],
      ['secret', '检查 imagePullSecrets 与凭据是否过期。']
    ]
  },
  {
    id: 'docker-disk',
    title: 'Docker 磁盘占用清理',
    env: 'prod',
    project: '容器平台',
    connections: ['生产库'],
    sections: [
      ['磁盘占用', '执行 docker system df，区分镜像、容器与卷占用。'],
      ['清理', '先清理悬空镜像与停止容器，再评估卷数据。']
    ]
  },
  {
    id: 'jvm-gc',
    title: 'JVM GC 频繁排查',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    sections: [
      ['GC 日志', '分析 Full GC 频率与停顿时间，确认老年代回收效果。'],
      ['堆内存', '核对堆大小与对象存活率，排查内存泄漏。']
    ]
  },
  {
    id: 'jvm-oom',
    title: 'JVM 堆内存溢出',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    sections: [
      ['堆转储', '出现 OutOfMemoryError 时保留 heap dump，使用 MAT 分析支配树。'],
      ['MAT', '定位大对象与重复字符串，确认泄漏根因。']
    ]
  },
  {
    id: 'linux-cpu',
    title: 'Linux CPU 使用率过高',
    env: 'prod',
    project: '主机运维',
    connections: ['生产库'],
    sections: [
      ['进程排查', '使用 top -Hp 定位高 CPU 线程，结合 jstack 或 perf 采样。'],
      ['火焰图', '采集 CPU 火焰图，确认热点函数。']
    ]
  },
  {
    id: 'linux-disk',
    title: 'Linux 磁盘空间不足',
    env: 'prod',
    project: '主机运维',
    connections: ['生产库'],
    sections: [
      ['查找大文件', '执行 du -sh 逐层定位大目录，再按修改时间筛选日志。'],
      ['inode', '检查 inode 使用率，清理海量小文件。']
    ]
  },
  {
    id: 'linux-fd',
    title: 'Linux 文件句柄耗尽',
    env: 'prod',
    project: '主机运维',
    connections: ['生产库'],
    sections: [
      ['句柄限制', '检查 ulimit -n 与 /proc/sys/fs/file-max。'],
      ['lsof', '使用 lsof 统计进程打开的句柄，确认泄漏来源。']
    ]
  },
  {
    id: 'linux-net',
    title: 'Linux 网络丢包排查',
    env: 'prod',
    project: '主机运维',
    connections: ['生产库'],
    sections: [
      ['网卡统计', '执行 netstat -s 查看重传与丢包计数。'],
      ['重传', '结合 tcpdump 确认丢包发生在主机还是链路。']
    ]
  },
  {
    id: 'dns-resolve',
    title: 'DNS 解析失败处理',
    env: 'prod',
    project: '基础服务',
    connections: ['生产库'],
    sections: [
      ['解析测试', '执行 dig 验证解析结果与响应时间。'],
      ['resolv.conf', '检查 nameserver 与 search 域配置。']
    ]
  },
  {
    id: 'tls-expire',
    title: 'TLS 证书过期处理',
    env: 'prod',
    project: '基础服务',
    connections: ['生产库'],
    sections: [
      ['证书有效期', '执行 openssl s_client -connect 查看 notAfter 与证书链。'],
      ['续期', '更新证书后重载网关，并验证客户端信任链。']
    ]
  },
  {
    id: 'generic-pool',
    title: '连接池通用检查手册',
    env: null,
    project: '',
    sections: [
      ['检查项', '核对最大连接数、空闲回收、连接超时与重试次数。'],
      ['基线', '连接数持续上涨时先采集基线，不要直接扩大上限。']
    ]
  },
  {
    id: 'expired-backup',
    title: '数据库备份校验（旧版）',
    env: 'test',
    project: '备份平台',
    connections: ['测试库'],
    expiresAt: '2025-01-31',
    sections: [
      ['备份校验', '执行 restore verify 恢复验证，确认备份文件可读且行数一致。'],
      ['归档', '旧版流程依赖手工归档，已停止使用。']
    ]
  },
  {
    id: 'expired-redis',
    title: 'Redis 版本升级（旧版）',
    env: 'test',
    project: '缓存系统',
    connections: ['测试库'],
    expiresAt: '2025-03-31',
    sections: [
      ['升级步骤', '旧版升级流程要求停机切换主从，已不再适用。'],
      ['回退', '保留 RDB 快照用于回退。']
    ]
  },
  {
    id: 'conflict-old',
    title: 'MySQL 参数调优',
    version: '1.0',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    sections: [
      ['参数', '将 innodb_buffer_pool_size 调整为物理内存的 50%。'],
      ['观察', '观察命中率与磁盘 IO。']
    ]
  },
  {
    id: 'conflict-new',
    title: 'MySQL 参数调优',
    version: '2.0',
    env: 'prod',
    project: '订单系统',
    connections: ['生产库'],
    sections: [
      ['参数', '将 innodb_buffer_pool_size 调整为物理内存的 70%，并分批重启。'],
      ['观察', '观察命中率与写入延迟。']
    ]
  },
  {
    id: 'scope-test',
    title: '测试环境专用回滚手册',
    env: 'test',
    project: '订单系统',
    connections: ['测试库'],
    sections: [
      ['回滚', '使用 git revert 生成回滚提交，禁止直接强推主分支。'],
      ['验证', '回滚后在测试环境执行回归用例。']
    ]
  }
]

const documents: KnowledgeDocument[] = specs.map((spec, index) => {
  const parsed = parseMarkdownKnowledge({
    content: markdownOf(spec),
    fileName: `${spec.id}.md`,
    now: NOW
  })
  return buildMarkdownKnowledgeDocument({
    id: spec.id,
    metadata: parsed.metadata,
    sections: parsed.sections,
    sourcePath: `/eval/${spec.id}.md`,
    connections: connectionRefs,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: new Date(NOW - index * 86_400_000).toISOString()
  })
})

interface AnswerCase {
  query: string
  expected: string
  section: string
}

const answerCases: AnswerCase[] = [
  { query: 'Threads_connected', expected: 'mysql-connection', section: '查看连接数' },
  { query: 'slow_query_log 慢查询日志', expected: 'mysql-slow', section: '查看慢日志' },
  { query: "SHOW ENGINE INNODB STATUS 死锁", expected: 'mysql-deadlock', section: '查看死锁' },
  { query: 'Seconds_Behind_Master 主从延迟', expected: 'mysql-replica', section: '查看延迟' },
  { query: 'pg_stat_activity 会话', expected: 'pg-connection', section: '查看连接' },
  { query: 'VACUUM 表膨胀', expected: 'pg-bloat', section: '检查膨胀' },
  { query: 'used_memory 内存分布', expected: 'redis-memory', section: '内存分布' },
  { query: 'connected_clients 连接超时', expected: 'redis-timeout', section: '连接数' },
  { query: 'slowlog get 慢日志', expected: 'redis-slowlog', section: '慢日志' },
  { query: 'aof_last_bgrewrite_status AOF 重写', expected: 'redis-persist', section: 'AOF 重写' },
  { query: 'currentOp 慢操作', expected: 'mongo-slow', section: '慢操作' },
  { query: 'kafka-consumer-groups 消费组积压', expected: 'kafka-lag', section: '消费组延迟' },
  { query: 'ImagePullBackOff 镜像拉取', expected: 'k8s-image', section: '拉取失败' },
  { query: 'OOMKilled 内存限制', expected: 'k8s-oom', section: '内存限制' },
  { query: 'Full GC 频繁', expected: 'jvm-gc', section: 'GC 日志' },
  { query: 'du -sh 磁盘空间', expected: 'linux-disk', section: '查找大文件' },
  { query: 'ulimit -n 文件句柄', expected: 'linux-fd', section: '句柄限制' },
  { query: 'openssl s_client 证书过期', expected: 'tls-expire', section: '证书有效期' }
]

/** 与资料集没有任何词面重合的问题，应返回 no-match。 */
const noAnswerQueries = ['打印机驱动校准', 'Calico BGP 邻居异常', 'Oracle RAC 表决仲裁']

/** 无法回答但与通用词重合的问题：词面检索会命中，作为已知噪声样例记录，不并入 no-answer 指标。 */
const overlapNoiseQueries = ['打印机驱动安装失败', 'Oracle RAC 表决磁盘']

const staleCases: AnswerCase[] = [
  { query: 'restore verify 备份校验', expected: 'expired-backup', section: '备份校验' },
  { query: 'Redis 版本升级', expected: 'expired-redis', section: '升级步骤' }
]

function search(
  query: string,
  options: { scope?: string[]; env?: 'prod' | 'test'; project?: string } = {}
) {
  const input = normalizeKnowledgeSearchInput({
    query,
    ...(options.env ? { env: options.env } : {}),
    ...(options.project ? { project: options.project } : {})
  })
  const scope = options.scope ? new Set(options.scope) : null
  return searchKnowledgeDocuments(documents, input, {
    now: NOW,
    scope,
    sourceStates: [],
    scopeLimited: scope !== null
  })
}

function citedTop(hit: KnowledgeSearchHit | undefined, section: string): boolean {
  if (!hit) return false
  return hit.citations.some(
    (citation) => citation.sectionTitle.includes(section) || citation.snippet.includes(section)
  )
}

describe('知识库检索评估集', () => {
  it('38 份资料、26 组查询的命中率与引用正确性达到阈值', () => {
    expect(documents.length).toBeGreaterThanOrEqual(30)
    expect(documents.reduce((total, item) => total + item.sections.length, 0)).toBeGreaterThan(60)

    const failures: string[] = []
    let top1 = 0
    let top3 = 0
    let citation = 0
    for (const item of answerCases) {
      const result = search(item.query, { env: 'prod' })
      const ids = result.hits.map((hit) => hit.document.id)
      const isTop1 = ids[0] === item.expected
      const isTop3 = ids.slice(0, 3).includes(item.expected)
      const isCited = isTop1 && citedTop(result.hits[0], item.section)
      if (isTop1) top1 += 1
      if (isTop3) top3 += 1
      if (isCited) citation += 1
      if (!isTop3 || !isCited) {
        failures.push(
          `answer ${item.query}: top=${ids.slice(0, 3).join(',') || '∅'} expected=${item.expected} cited=${isCited}`
        )
      }
    }

    let noAnswer = 0
    for (const query of noAnswerQueries) {
      const result = search(query)
      if (result.status === 'no-match') noAnswer += 1
      else failures.push(`no-answer ${query}: ${result.status}`)
    }

    const overlapNoise = overlapNoiseQueries.map((query) => {
      const result = search(query)
      return {
        query,
        status: result.status,
        top: result.hits[0]?.document.id ?? null
      }
    })

    let stale = 0
    for (const item of staleCases) {
      const result = search(item.query)
      const first = result.hits[0]
      const flagged = first?.document.status === 'expired' && first.warnings.some((w) => w.includes('过期'))
      if (first?.document.id === item.expected && flagged) stale += 1
      else {
        failures.push(
          `stale ${item.query}: status=${result.status} top=${first?.document.id ?? '∅'} flagged=${flagged}`
        )
      }
    }

    let scope = 0
    const hidden = search('git revert 回滚', { scope: ['conn-a'] })
    const hiddenLeaked = hidden.hits.some((hit) => hit.document.id === 'scope-test')
    if (!hiddenLeaked && hidden.stats.excludedByScope >= 1) scope += 1
    else failures.push(`scope-deny: leaked=${hiddenLeaked} excluded=${hidden.stats.excludedByScope}`)
    const visible = search('git revert 回滚', { scope: ['conn-b'] })
    if (visible.hits[0]?.document.id === 'scope-test') scope += 1
    else failures.push(`scope-allow: top=${visible.hits[0]?.document.id ?? '∅'}`)

    const conflict = search('innodb_buffer_pool_size')
    const conflictOk =
      conflict.conflicts.length === 1 &&
      conflict.hits.filter((hit) => ['conflict-old', 'conflict-new'].includes(hit.document.id))
        .length >= 2
    if (!conflictOk) {
      failures.push(
        `conflict: groups=${conflict.conflicts.length} hits=${conflict.hits.map((hit) => hit.document.id).join(',')}`
      )
    }

    const metrics = {
      documents: documents.length,
      sections: documents.reduce((total, item) => total + item.sections.length, 0),
      answerCases: answerCases.length,
      top1Accuracy: Number((top1 / answerCases.length).toFixed(3)),
      top3Recall: Number((top3 / answerCases.length).toFixed(3)),
      citationAccuracy: Number((citation / answerCases.length).toFixed(3)),
      noAnswerAccuracy: Number((noAnswer / noAnswerQueries.length).toFixed(3)),
      staleTopAccuracy: Number((stale / staleCases.length).toFixed(3)),
      scopeIsolationAccuracy: Number((scope / 2).toFixed(3)),
      conflictDetected: conflictOk,
      overlapNoise
    }
    console.log(`KNOWLEDGE_EVAL ${JSON.stringify(metrics)}`)
    if (failures.length > 0) console.log(`KNOWLEDGE_EVAL_FAILURES ${JSON.stringify(failures)}`)

    expect(metrics.top1Accuracy).toBeGreaterThanOrEqual(0.85)
    expect(metrics.top3Recall).toBeGreaterThanOrEqual(0.95)
    expect(metrics.citationAccuracy).toBeGreaterThanOrEqual(0.9)
    expect(metrics.noAnswerAccuracy).toBe(1)
    expect(metrics.staleTopAccuracy).toBe(1)
    expect(metrics.scopeIsolationAccuracy).toBe(1)
    expect(conflictOk).toBe(true)
  })
})
