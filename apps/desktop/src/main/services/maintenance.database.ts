import type { QueryResult, TestConnectionResult } from '../../shared/api'
import type { Finding } from '../../shared/maintenance'
import { finding } from './maintenance.model'

interface Metric {
  key: string
  label: string
  sql: string
  unit: string
  threshold?: number
  note?: string
}

const SQL: Record<'mysql' | 'postgres', Metric[]> = {
  mysql: [
    {
      key: 'connected', label: '全局连接使用率', unit: '%', threshold: 80,
      sql: `SELECT ROUND(100 * VARIABLE_VALUE / NULLIF(@@max_connections, 0), 2)
        FROM performance_schema.global_status WHERE VARIABLE_NAME='Threads_connected'`
    },
    {
      key: 'waiting', label: 'InnoDB 锁等待', unit: ' 个', threshold: 1,
      sql: 'SELECT COUNT(*) FROM performance_schema.data_lock_waits'
    },
    {
      key: 'long', label: '超过 60 秒的事务', unit: ' 个', threshold: 1,
      sql: 'SELECT COUNT(*) FROM information_schema.innodb_trx WHERE TIMESTAMPDIFF(SECOND,trx_started,NOW()) > 60'
    },
    {
      key: 'slow', label: '慢查询累计', unit: ' 次', note: '服务器累计值，重启后可能重置',
      sql: "SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE VARIABLE_NAME='Slow_queries'"
    },
    {
      key: 'size', label: '当前库最大表估算', unit: ' MiB',
      sql: 'SELECT ROUND(MAX(data_length + index_length) / 1048576, 2) FROM information_schema.tables WHERE table_schema=DATABASE()'
    },
    {
      key: 'replication', label: '复制接收通道异常数', unit: ' 个', threshold: 1,
      sql: "SELECT SUM(SERVICE_STATE <> 'ON') FROM performance_schema.replication_connection_status",
      note: '仅检查接收通道，未测量回放延迟'
    }
  ],
  postgres: [
    {
      key: 'connected', label: '客户端连接使用率', unit: '%', threshold: 80,
      sql: `SELECT ROUND(100.0 * COUNT(*) / NULLIF(current_setting('max_connections')::int,0), 2)
        FROM pg_stat_activity WHERE backend_type='client backend'`
    },
    {
      key: 'waiting', label: '待授予锁', unit: ' 个', threshold: 1,
      sql: 'SELECT COUNT(*) FROM pg_locks WHERE NOT granted'
    },
    {
      key: 'long', label: '超过 60 秒的可见事务', unit: ' 个', threshold: 1,
      sql: "SELECT COUNT(*) FROM pg_stat_activity WHERE xact_start < NOW() - interval '60 seconds' AND datname=current_database()"
    },
    {
      key: 'slow', label: '运行超过 10 秒的可见查询', unit: ' 个', threshold: 1,
      sql: `SELECT COUNT(*) FROM pg_stat_activity WHERE query_start < NOW() - interval '10 seconds'
        AND state='active' AND datname=current_database()`
    },
    {
      key: 'size', label: '当前库最大用户表', unit: ' MiB',
      sql: 'SELECT ROUND(MAX(pg_total_relation_size(relid)) / 1048576.0, 2) FROM pg_stat_user_tables'
    },
    {
      key: 'replication', label: '下游最大回放延迟', unit: ' s', threshold: 30,
      sql: 'SELECT ROUND(MAX(EXTRACT(EPOCH FROM replay_lag))::numeric, 2) FROM pg_stat_replication',
      note: '空值可表示无下游、空闲或权限不足'
    }
  ]
}

export function failureReason(message: string): string {
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|域名|解析主机/i.test(message)) return '域名解析失败，请核对名称与本机 DNS'
  if (/ECONNREFUSED|连接被拒绝|拒绝连接/i.test(message)) return '连接被拒绝，请核对服务状态和已配置端口'
  if (/timeout|timed out|超时/i.test(message)) return '连接或查询超时，请核对网络与服务负载'
  if (/certificate|TLS|SSL|证书/i.test(message)) return 'TLS 握手或证书校验失败'
  if (/权限|拒绝访问|denied|permission|privilege/i.test(message)) return '权限不足，请核对只读权限和可见范围'
  if (/密码|认证|password|auth/i.test(message)) return '认证未完成，请检查已保存的连接配置'
  return '采集失败，请检查连接、引擎版本和指标可用性'
}

export function connectivity(result: TestConnectionResult): Finding[] {
  return [
    finding(result.ok ? 'pass' : 'failed', '桌面端 → 已保存服务',
      result.ok ? `应用层握手通过，耗时 ${result.latencyMs ?? '未知'} ms` : failureReason(result.message)),
    finding('info', '范围', '从当前桌面端发起，不代表应用容器、代理或其他网络位置的可达性')
  ]
}

type Previous = { metrics?: Record<string, number>; startedAt: string }
type Samples = { findings: Finding[]; metrics: Record<string, number> }

function appendSample(
  result: Samples, previous: Previous | undefined, metric: Omit<Metric, 'sql'>, value: unknown
): void {
  const { key, label, unit, threshold, note } = metric
  if ((typeof value !== 'string' && typeof value !== 'number') ||
    (typeof value === 'string' && !/^\d+(\.\d+)?$/.test(value)) || !Number.isFinite(Number(value)) || Number(value) < 0) {
    result.findings.push(finding('unknown', label, note ?? '未取得有效数值，请核对该指标是否适用及当前可见权限'))
    return
  }
  const current = Number(value)
  const last = previous?.metrics?.[key]
  const delta = last === undefined ? '' : ` · 上次 ${last}${unit} · 变化 ${current > last ? '+' : ''}${Number((current - last).toFixed(2))}${unit}`
  const rule = threshold === undefined ? '' : ` · ≥ ${threshold}${unit} 提醒`
  result.metrics[key] = current
  result.findings.push(finding(threshold !== undefined && current >= threshold ? 'review' : 'info', label,
    `${current}${unit}${rule}${delta}${note ? ' · ' + note : ''}`))
}

function newSample(previous?: Previous): Samples {
  return {
    findings: [finding('info', '读取范围', '仅统计当前账号可见指标。数值变化不能单独证明维护效果或根因' +
      (previous ? ' · 对比 ' + previous.startedAt : ' · 首次采样，维护后可复测'))],
    metrics: {}
  }
}

export async function readDatabase(
  type: 'mysql' | 'postgres', query: (sql: string) => Promise<QueryResult>, previous?: Previous
): Promise<Samples> {
  const result = newSample(previous)
  const started = Date.now()
  for (const metric of SQL[type]) {
    if (Date.now() - started >= 30_000) {
      result.findings.push(finding('unknown', metric.label, '采样预算已耗尽，未发起此项检查'))
      continue
    }
    try {
      const response = await query(metric.sql)
      appendSample(result, previous, metric, response.rows[0]?.[0])
    } catch (error) {
      result.findings.push(finding('failed', metric.label, failureReason(error instanceof Error ? error.message : '')))
    }
  }
  const { connected, waiting, long, slow } = result.metrics
  if (connected >= 80) result.findings.push(finding('review', '连接压力', '对照连接池峰值、应用部署和事务日志，核对连接归还与慢请求，勿凭单次采样终止会话'))
  if (waiting > 0 || long > 0 || (type === 'postgres' && slow > 0)) {
    result.findings.push(finding('review', '排查建议', '核对阻塞关系和业务事务边界，确认影响范围，再审阅处置方案并复测'))
  }
  return result
}

export async function readRedis(
  read: (section: 'memory' | 'replication') => Promise<string>, previous?: Previous
): Promise<Samples> {
  const result = newSample(previous)
  for (const section of ['memory', 'replication'] as const) {
    try {
      const values = new Map((await read(section)).split(/\r?\n/).map(line => {
        const index = line.indexOf(':')
        return [line.slice(0, index), line.slice(index + 1)]
      }))
      if (section === 'memory') {
        const memory = Number(values.get('used_memory'))
        const maximum = Number(values.get('maxmemory'))
        appendSample(result, previous, { key: 'size', label: '内存占用', unit: ' MiB' },
          memory > 0 ? Number((memory / 1048576).toFixed(2)) : undefined)
        appendSample(result, previous, { key: 'memoryRatio', label: '内存上限使用率', unit: '%', threshold: 85,
          note: maximum === 0 ? '未设置 maxmemory，无法推算剩余容量' : undefined },
          maximum > 0 && memory > 0 ? Number((100 * memory / maximum).toFixed(2)) : undefined)
        appendSample(result, previous, { key: 'fragmentation', label: '内存碎片率', unit: ' 倍', threshold: 1.5 },
          values.get('mem_fragmentation_ratio'))
      } else if (values.get('role') === 'master') {
        appendSample(result, previous, { key: 'replicas', label: '已连接副本', unit: ' 个' }, values.get('connected_slaves'))
        const lag = [...values.entries()].filter(([key]) => /^slave\d+$/.test(key)).map(([, value]) =>
          Number(/(?:^|,)lag=(\d+)(?:,|$)/.exec(value)?.[1]))
        appendSample(result, previous, { key: 'replication', label: '最大副本确认间隔', unit: ' s', threshold: 30 },
          lag.length ? Math.max(...lag) : null)
      } else if (values.get('role') === 'slave') {
        const status = values.get('master_link_status')
        result.findings.push(finding(status === 'up' ? 'pass' : status === 'down' ? 'failed' : 'unknown', '上游链路',
          status === 'up' ? '已连接' : status === 'down' ? '已断开，核对复制和上游状态' : '未获得链路状态'))
        appendSample(result, previous, { key: 'upstream', label: '距上游最近通信', unit: ' s', threshold: 30 },
          values.get('master_last_io_seconds_ago'))
      } else {
        result.findings.push(finding('unknown', '复制关系', '未取得已知角色'))
      }
    } catch (error) {
      result.findings.push(finding('failed', 'INFO ' + section, failureReason(error instanceof Error ? error.message : '')))
    }
  }
  return result
}
