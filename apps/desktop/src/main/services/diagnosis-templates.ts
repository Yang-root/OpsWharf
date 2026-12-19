import type {
  DiagnosisLogSource,
  DiagnosisPlaybookSummary,
  DiagnosisRequirement,
  DiagnosisStepKind
} from '../../shared/api'

export type SqlDialect = 'mysql' | 'postgres'

/** 固定步骤 ID：服务与纯逻辑层共用，避免字符串散落。 */
export const DIAGNOSIS_STEP_IDS = {
  sshMetrics: 'ssh-metrics',
  systemLog: 'ssh-log-system',
  authLog: 'ssh-log-auth',
  dbStatus: 'sql-db-status',
  dbCapacity: 'sql-db-capacity',
  dbActivity: 'sql-db-activity',
  dbLocks: 'sql-db-locks'
} as const


/** 单个固定步骤；SQL 步骤按方言分别写死，不接受渲染层输入。 */
export interface DiagnosisStepDefinition {
  id: string
  title: string
  kind: DiagnosisStepKind
  /** 仅日志步骤使用：固定日志来源 */
  logSource?: DiagnosisLogSource
  /** 仅 SQL 步骤使用：各方言的固定只读语句 */
  sql?: Record<SqlDialect, string>
  /** 仅在这些方言下执行；缺省表示全部方言 */
  dialects?: SqlDialect[]
}

export interface DiagnosisPlaybook extends DiagnosisPlaybookSummary {
  steps: DiagnosisStepDefinition[]
}

const MYSQL_STATUS = `SHOW GLOBAL STATUS
WHERE Variable_name IN ('Uptime', 'Threads_connected', 'Threads_running', 'Slow_queries')`

const MYSQL_CAPACITY = `SELECT @@max_connections AS max_connections,
       COUNT(*) AS current_connections
FROM information_schema.PROCESSLIST`

const MYSQL_ACTIVITY = `SELECT ID, USER, HOST, DB, COMMAND, TIME AS duration_seconds, STATE, LEFT(INFO, 200) AS query
FROM information_schema.PROCESSLIST
WHERE COMMAND <> 'Sleep'
ORDER BY TIME DESC
LIMIT 20`

const MYSQL_LOCKS = `SELECT trx_id, trx_state, trx_started, trx_mysql_thread_id, LEFT(trx_query, 200) AS query
FROM information_schema.INNODB_TRX
WHERE trx_state = 'LOCK WAIT'
LIMIT 20`

const PG_STATUS = `SELECT current_setting('max_connections')::int AS max_connections,
       (SELECT count(*) FROM pg_stat_activity)::int AS current_connections,
       (SELECT count(*) FROM pg_stat_activity WHERE state <> 'idle')::int AS active_connections,
       EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time()))::bigint AS uptime_seconds`

const PG_ACTIVITY = `SELECT pid, usename, state,
       EXTRACT(EPOCH FROM (now() - query_start))::int AS duration_seconds,
       LEFT(query, 200) AS query
FROM pg_stat_activity
WHERE state <> 'idle' AND query_start IS NOT NULL
ORDER BY query_start
LIMIT 20`

const PG_LOCKS = `SELECT pid, wait_event_type, wait_event, state, LEFT(query, 200) AS query
FROM pg_stat_activity
WHERE wait_event_type = 'Lock'
LIMIT 20`

const SSH_METRICS_STEP: DiagnosisStepDefinition = {
  id: DIAGNOSIS_STEP_IDS.sshMetrics,
  title: '主机资源指标',
  kind: 'ssh-metrics'
}

const SSH_SYSTEM_LOG_STEP: DiagnosisStepDefinition = {
  id: DIAGNOSIS_STEP_IDS.systemLog,
  title: '系统日志尾部',
  kind: 'ssh-log',
  logSource: 'system'
}

const SSH_AUTH_LOG_STEP: DiagnosisStepDefinition = {
  id: DIAGNOSIS_STEP_IDS.authLog,
  title: '认证日志尾部',
  kind: 'ssh-log',
  logSource: 'auth'
}

const SQL_STATUS_STEP: DiagnosisStepDefinition = {
  id: DIAGNOSIS_STEP_IDS.dbStatus,
  title: '数据库运行状态',
  kind: 'sql',
  sql: { mysql: MYSQL_STATUS, postgres: PG_STATUS }
}

const SQL_CAPACITY_STEP: DiagnosisStepDefinition = {
  id: DIAGNOSIS_STEP_IDS.dbCapacity,
  title: '连接容量',
  kind: 'sql',
  sql: { mysql: MYSQL_CAPACITY, postgres: PG_STATUS },
  // PG 的连接容量已包含在数据库状态里，避免重复采集
  dialects: ['mysql']
}

const SQL_ACTIVITY_STEP: DiagnosisStepDefinition = {
  id: DIAGNOSIS_STEP_IDS.dbActivity,
  title: '活动会话与长查询',
  kind: 'sql',
  sql: { mysql: MYSQL_ACTIVITY, postgres: PG_ACTIVITY }
}

const SQL_LOCKS_STEP: DiagnosisStepDefinition = {
  id: DIAGNOSIS_STEP_IDS.dbLocks,
  title: '锁等待',
  kind: 'sql',
  sql: { mysql: MYSQL_LOCKS, postgres: PG_LOCKS }
}

/**
 * 剧本固定在主进程：渲染层只传 playbookId 与连接 ID，
 * 不接受 SQL、命令、日志路径或阈值。
 */
const PLAYBOOKS: DiagnosisPlaybook[] = [
  {
    id: 'adaptive-triage',
    name: '按证据排查主机与数据库',
    description: '先看资源、连接和锁等待。发现异常或采集不完整时，再查系统日志或活动会话。',
    requires: ['ssh', 'sql'],
    steps: [SSH_METRICS_STEP, SQL_STATUS_STEP, SQL_CAPACITY_STEP, SQL_LOCKS_STEP,
      SSH_SYSTEM_LOG_STEP, SQL_ACTIVITY_STEP]
  },
  {
    id: 'host-db-slow',
    name: '主机与数据库联合排查',
    description: '主机指标、系统 / 认证日志、数据库连接与锁等待一次采集',
    requires: ['ssh', 'sql'],
    steps: [
      SSH_METRICS_STEP,
      SSH_SYSTEM_LOG_STEP,
      SSH_AUTH_LOG_STEP,
      SQL_STATUS_STEP,
      SQL_CAPACITY_STEP,
      SQL_ACTIVITY_STEP,
      SQL_LOCKS_STEP
    ]
  },
  {
    id: 'host-resource',
    name: '主机资源与登录排查',
    description: '负载、内存、磁盘与系统 / 认证日志中的异常线索',
    requires: ['ssh'],
    steps: [SSH_METRICS_STEP, SSH_SYSTEM_LOG_STEP, SSH_AUTH_LOG_STEP]
  },
  {
    id: 'db-lock',
    name: '数据库连接与锁排查',
    description: '连接容量、活动会话、长查询与锁等待',
    requires: ['sql'],
    steps: [SQL_STATUS_STEP, SQL_CAPACITY_STEP, SQL_ACTIVITY_STEP, SQL_LOCKS_STEP]
  },
  {
    id: 'host-group',
    name: '多主机资源对比',
    description: '选择 2 至 8 台 SSH 主机，比较每核负载、内存和磁盘，找出共同异常。',
    requires: ['ssh'],
    steps: [SSH_METRICS_STEP]
  }
]

export function listDiagnosisPlaybooks(): DiagnosisPlaybookSummary[] {
  return PLAYBOOKS.map(({ id, name, description, requires }) => ({
    id,
    name,
    description,
    requires
  }))
}

export function findDiagnosisPlaybook(id: string): DiagnosisPlaybook | null {
  return PLAYBOOKS.find((item) => item.id === id) ?? null
}

/** 按方言解析实际步骤；SQL 步骤只保留有对应语句且支持该方言的项。 */
export function resolveDiagnosisSteps(
  playbook: DiagnosisPlaybook,
  dialect: SqlDialect | null
): DiagnosisStepDefinition[] {
  return playbook.steps.filter((step) => {
    if (step.kind !== 'sql') return true
    if (!dialect) return false
    if (step.dialects && !step.dialects.includes(dialect)) return false
    return Boolean(step.sql?.[dialect])
  })
}

/** 剧本是否声明需要某种连接。 */
export function playbookRequires(
  playbook: DiagnosisPlaybook,
  requirement: DiagnosisRequirement
): boolean {
  return playbook.requires.includes(requirement)
}

/** IPC 与 Agent 共用，禁止静默丢弃或修剪用户给出的目标。 */
export function groupTargets(playbookId: string, input: {
  sshConnectionIds?: unknown; sshConnectionId?: unknown; sqlConnectionId?: unknown
}): string[] | undefined {
  const ids = input.sshConnectionIds
  if (playbookId !== 'host-group') {
    if (ids !== undefined) throw new Error('仅多主机资源对比支持连接列表')
    return
  }
  if (input.sshConnectionId !== undefined || input.sqlConnectionId !== undefined) {
    throw new Error('多主机诊断不能混用单连接参数')
  }
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 8 ||
      Array.from(ids).some(id => typeof id !== 'string' || !id || id.trim() !== id) ||
      new Set(ids).size !== ids.length) {
    throw new Error('请选择 2 至 8 个不同的 SSH 连接')
  }
  return [...ids]
}
