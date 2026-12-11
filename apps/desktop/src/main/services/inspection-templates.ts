import type { InspectionTemplateSummary } from '../../shared/api'
import type { RedisInfoSection } from '../connectors/redis.connector'

export interface InspectionTemplate extends InspectionTemplateSummary {
  /** MySQL / PostgreSQL 固定只读 SQL */
  sql?: string
  /** Redis 固定 INFO 分区 */
  redisSection?: RedisInfoSection
  /** 固定容器健康检查（只读 docker ps） */
  docker?: 'container-health'
}

const MAX_INFO_ROWS = 200

/**
 * 巡检模板固定在主进程：渲染层只传 templateId，
 * 不接受自定义 SQL 或 Redis 命令，避免批量入口变成任意执行通道。
 */
const TEMPLATES: InspectionTemplate[] = [
  {
    id: 'mysql-table-size',
    type: 'mysql',
    name: '表容量 Top 50',
    description: '按数据量排序查看当前库表行数与占用空间',
    sql: `SELECT TABLE_NAME,
       TABLE_ROWS,
       ROUND((DATA_LENGTH + INDEX_LENGTH) / 1024 / 1024, 2) AS size_mb
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
ORDER BY DATA_LENGTH DESC
LIMIT 50`
  },
  {
    id: 'mysql-activity',
    type: 'mysql',
    name: '活动会话',
    description: '查看非 Sleep 的会话与执行时间',
    sql: `SELECT ID, USER, HOST, DB, COMMAND, TIME, STATE, LEFT(INFO, 200) AS INFO
FROM information_schema.PROCESSLIST
WHERE COMMAND <> 'Sleep'
ORDER BY TIME DESC
LIMIT 50`
  },
  {
    id: 'mysql-status',
    type: 'mysql',
    name: '关键状态指标',
    description: '连接数、运行线程、运行时长、查询量与慢查询',
    sql: `SHOW GLOBAL STATUS
WHERE Variable_name IN ('Threads_connected', 'Threads_running', 'Uptime', 'Queries', 'Slow_queries')`
  },
  {
    id: 'postgres-table-size',
    type: 'postgres',
    name: '表容量 Top 50',
    description: '按总大小排序查看用户表',
    sql: `SELECT relname AS table_name,
       n_live_tup AS live_rows,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size
FROM pg_stat_user_tables
ORDER BY pg_total_relation_size(relid) DESC
LIMIT 50`
  },
  {
    id: 'postgres-activity',
    type: 'postgres',
    name: '活动会话',
    description: '查看非 idle 的会话与最近查询',
    sql: `SELECT pid, usename, client_addr, state, query_start, LEFT(query, 200) AS query
FROM pg_stat_activity
WHERE state <> 'idle'
ORDER BY query_start
LIMIT 50`
  },
  {
    id: 'postgres-database-size',
    type: 'postgres',
    name: '数据库容量',
    description: '当前数据库大小与用户表数量',
    sql: `SELECT current_database() AS database,
       pg_size_pretty(pg_database_size(current_database())) AS size,
       (SELECT count(*) FROM pg_stat_user_tables) AS user_tables`
  },
  {
    id: 'redis-memory',
    type: 'redis',
    name: '内存使用',
    description: '读取 INFO memory 的内存与淘汰指标',
    redisSection: 'memory'
  },
  {
    id: 'redis-keyspace',
    type: 'redis',
    name: '键空间分布',
    description: '读取 INFO keyspace 的数据库键数量与过期键',
    redisSection: 'keyspace'
  },
  {
    id: 'redis-replication',
    type: 'redis',
    name: '主从状态',
    description: '读取 INFO replication 的角色与复制偏移',
    redisSection: 'replication'
  },
  {
    id: 'ssh-host-metrics',
    type: 'ssh',
    name: '主机资源指标',
    description: '负载、CPU、内存、磁盘、运行时长与网卡流量'
  },
  {
    id: 'ssh-docker-health',
    type: 'ssh',
    name: '容器健康巡检',
    description: '只读 docker ps 检查容器状态与健康，可自动转故障事件',
    docker: 'container-health',
    supportsFault: true
  }
]

export function listInspectionTemplates(): InspectionTemplateSummary[] {
  return TEMPLATES.map(({ id, type, name, description, supportsFault }) => ({
    id,
    type,
    name,
    description,
    ...(supportsFault ? { supportsFault: true } : {})
  }))
}

export function findInspectionTemplate(id: string): InspectionTemplate | null {
  return TEMPLATES.find((item) => item.id === id) ?? null
}

/** 把 INFO 文本拆成 [字段, 值]；跳过注释、空行与缺少冒号的行。 */
export function parseRedisInfoLines(text: string): string[][] {
  const rows: string[][] = []
  for (const line of text.split(/\r?\n/)) {
    if (rows.length >= MAX_INFO_ROWS) break
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const index = trimmed.indexOf(':')
    if (index <= 0) continue
    rows.push([trimmed.slice(0, index).trim(), trimmed.slice(index + 1).trim()])
  }
  return rows
}

/** Redis INFO 结果统一成表格；keyspace 拆成数据库维度。 */
export function toRedisReport(
  section: RedisInfoSection,
  text: string
): { columns: string[]; rows: string[][] } {
  const lines = parseRedisInfoLines(text)

  if (section === 'keyspace') {
    return {
      columns: ['数据库', '键数量', '过期键'],
      rows: lines.map(([db, value]) => {
        const keys = /(?:^|,)keys=(\d+)/.exec(value)?.[1] ?? '0'
        const expires = /(?:^|,)expires=(\d+)/.exec(value)?.[1] ?? '0'
        return [db, keys, expires]
      })
    }
  }

  return { columns: ['指标', '值'], rows: lines }
}
