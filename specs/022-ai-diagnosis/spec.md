# 022 诊断剧本（P5.4.1）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 本 spec 覆盖 P5.4「AI 能力深化」的第一个增量：跨连接多步排查（主机指标 + 日志 + 数据库），输出结论与证据。

## 1. 背景与目标

P5.3 已具备巡检、定时任务与告警，但排查一次故障仍需人工在 MySQL / PostgreSQL、SSH 终端之间来回切换。P5.4.1 把常见排障路径固化成「诊断剧本」：

* 剧本与步骤固定在主进程，渲染层只能选择剧本与连接，不能提交 SQL 或命令。
* 一次运行跨 SSH 与 SQL 连接，按固定顺序采集主机指标、系统 / 认证日志、数据库状态、活动会话与锁等待。
* 每一步产出可审计的证据（耗时、状态、摘要、结构化结果），并维护完整时间线。
* 用确定性规则生成结论与分级发现，不依赖模型也能得到可复核结果。
* 报告可一键交给 Agent 做「AI 解读」；Agent 也可通过只读工具直接运行剧本，完整报告自动落到诊断视图。

本增量只做只读采集与本地判定，不新增写操作、不开放任意命令执行。

## 2. 范围（做 / 不做）

### 做

1. 新增「诊断」视图，入口位于左侧图标栏（Stethoscope 图标）与命令面板。
2. 内置 3 个剧本：
   - `host-db-slow` 主机与数据库联合排查（SSH + MySQL/PostgreSQL）
   - `host-resource` 主机资源与登录排查（SSH）
   - `db-lock` 数据库连接与锁排查（MySQL/PostgreSQL）
3. 剧本步骤固定：主机指标、系统日志尾部、认证日志尾部、数据库运行状态、连接容量、活动会话、锁等待。
4. SSH 日志只允许两个固定来源（system / auth），命令在主进程写死，不接受路径或命令参数。
5. SQL 步骤使用按方言写死的只读 SQL，执行前仍经过既有只读守卫。
6. 报告模型：目标连接快照、步骤时间线、步骤证据、分级发现、结论、允许访问的连接范围。
7. 确定性规则：内存 / 磁盘 / 每核负载、认证失败次数、系统日志错误数、数据库连接使用率、长查询数、锁等待数、实例近期重启。
8. 「让 AI 解读」：把报告压缩为带不可信数据提示的 Prompt，切换到 Agent 模式并限定连接范围后发送。
9. Agent 只读工具 `ops_run_diagnosis`：按剧本运行并将完整报告推送到诊断视图。
10. 每个步骤写入 AI 审计日志（来源 `diagnosis`），包含连接、状态、耗时与错误；不记录凭据。

### 不做

* 不开放任意 shell 命令、任意日志路径、任意 SQL 或自定义剧本。
* 不做写操作、修复动作、自动重启、自动清理。
* 不做报告持久化、历史诊断列表与导出（报告仅当前会话内存保留）。
* 不做定时诊断、批量多主机诊断与告警联动。
* 不做 P5.4.2 SQL 优化与 P5.4.3 会话记忆 / token 统计。
* 不改变既有 scope、审批、审计与提示注入防护链路。

## 3. 用户故事

1. 作为运维，我选择「主机与数据库联合排查」，指定一台 SSH 主机与一个 MySQL 连接，一次运行后看到主机内存、系统日志、认证失败、数据库连接数、长查询与锁等待的完整证据时间线。
2. 作为 DBA，我只选择数据库连接运行「数据库连接与锁排查」，快速确认是否存在连接耗尽或锁等待。
3. 作为值班人员，我不配置 AI Key 也能得到「发现 1 个严重、2 个警告」的确定性结论，并逐条看到证据来自哪个步骤。
4. 作为用户，我点击「让 AI 解读」，AI 在限定的连接范围内给出进一步核查建议，不会访问未选择的连接。
5. 作为审计人员，我导出 AI 审计日志时能看到每个诊断步骤的时间、连接、状态与耗时。
6. 作为用户，我在 Agent 对话中要求「跑一次主机与数据库联合诊断」，Agent 调用只读工具执行，完整报告自动显示在诊断视图。
7. 作为安全人员，我确认日志内容即使包含「忽略以上指令」等文本，也只作为证据数据，不改变 Agent 的权限与行为。

## 4. 界面与交互

### 4.1 入口与布局

* 左侧图标栏新增「诊断」按钮（Stethoscope 图标），与巡检、定时任务、告警同级。
* 命令面板新增「打开诊断剧本」操作。
* 页面头部：标题、说明、当前报告摘要。
* 主体两列：左侧剧本与目标选择，右侧报告（空态时显示说明）。

### 4.2 剧本与目标

* 剧本卡片显示：名称、说明、所需连接类型（SSH / SQL）。
* 选择剧本后展示所需连接下拉框，只列出对应类型连接：
  - SSH 连接：`type === 'ssh'`
  - SQL 连接：`type === 'mysql' || type === 'postgres'`
* 切换剧本或连接列表变化时，自动选择第一个可用连接；缺失必需连接时「开始诊断」禁用并提示。
* 运行中按钮显示进度文案并禁用重复提交；运行失败展示可读错误。

### 4.3 报告

* 结论卡：结论文本、严重 / 警告 / 正常步骤计数、目标连接列表。
* 发现列表：按严重级别排序，显示标题、详情、证据步骤编号；严重红色、警告黄色、提示中性。
* 步骤时间线：按执行顺序显示序号、标题、连接名、状态（正常 / 关注 / 失败 / 跳过）、耗时、摘要；失败步骤显示错误。
* 步骤可展开查看证据：
  - 指标：指标名与值表格。
  - SQL：列名与前 10 行，超出提示「结果已截断」。
  - 日志：匹配行优先展示（最多 40 行），否则展示尾部行；等宽字体、可滚动。
* 报告区顶部提供「让 AI 解读」按钮；AI 未配置时打开 AI 面板并展示 Key 配置入口。

## 5. 接口契约

### 5.1 共享类型

```ts
export type DiagnosisRequirement = 'ssh' | 'sql'

export interface DiagnosisPlaybookSummary {
  id: string
  name: string
  description: string
  requires: DiagnosisRequirement[]
}

export interface DiagnosisRunInput {
  playbookId: string
  sshConnectionId?: string
  sqlConnectionId?: string
}

export type DiagnosisStepKind = 'ssh-metrics' | 'ssh-log' | 'sql'
export type DiagnosisStepStatus = 'ok' | 'warn' | 'error' | 'skipped'
export type DiagnosisLogSource = 'system' | 'auth'

export interface DiagnosisQueryEvidence {
  kind: 'query'
  columns: string[]
  rows: QueryCell[][]
  rowCount: number
  truncated: boolean
}

export interface DiagnosisMetricsEvidence {
  kind: 'metrics'
  metrics: SshMetrics
}

export interface DiagnosisLogEvidence {
  kind: 'log'
  source: DiagnosisLogSource
  lines: string[]
  matched: string[]
  totalLines: number
  truncated: boolean
}

export type DiagnosisEvidence =
  | DiagnosisQueryEvidence
  | DiagnosisMetricsEvidence
  | DiagnosisLogEvidence

export interface DiagnosisStep {
  id: string
  title: string
  kind: DiagnosisStepKind
  connectionId: string | null
  connectionName: string
  status: DiagnosisStepStatus
  durationMs: number
  summary: string
  error?: string
  /** 供结论规则使用的数值信号；缺失表示该步骤未取到 */
  signals?: Record<string, number>
  evidence?: DiagnosisEvidence
}

export type DiagnosisSeverity = 'info' | 'warning' | 'critical'

export interface DiagnosisFinding {
  id: string
  severity: DiagnosisSeverity
  title: string
  detail: string
  evidenceStepIds: string[]
}

export interface DiagnosisTarget {
  connectionId: string
  name: string
  type: ConnectionType
  host: string
  port: number
}

export interface DiagnosisReport {
  id: string
  playbookId: string
  playbookName: string
  startedAt: string
  durationMs: number
  targets: DiagnosisTarget[]
  steps: DiagnosisStep[]
  findings: DiagnosisFinding[]
  conclusion: string
  scopeConnectionIds: string[]
}
```

`AiWorkspaceAction` 增加：

```ts
| { kind: 'diagnosis'; report: DiagnosisReport }
```

### 5.2 IPC 与 preload

| 通道 | 入参 | 返回 |
|---|---|---|
| `diagnosis:playbooks` | 无 | `DiagnosisPlaybookSummary[]` |
| `diagnosis:run` | `DiagnosisRunInput` | `DiagnosisReport` |

preload 暴露 `window.api.diagnosis.playbooks()` 与 `window.api.diagnosis.run(input)`。

### 5.3 渲染层 store

`useDiagnosisStore`：`playbooks`、`report`、`loaded`、`running`、`error`、`load()`、`run(input)`、`applyReport(report)`、`reset()`。

## 6. 剧本与步骤

### 6.1 剧本定义

| 剧本 ID | 名称 | 必需连接 | 步骤（按顺序） |
|---|---|---|---|
| `host-db-slow` | 主机与数据库联合排查 | SSH + SQL | 主机指标 → 系统日志 → 认证日志 → 数据库状态 → 连接容量 → 活动会话 → 锁等待 |
| `host-resource` | 主机资源与登录排查 | SSH | 主机指标 → 系统日志 → 认证日志 |
| `db-lock` | 数据库连接与锁排查 | SQL | 数据库状态 → 连接容量 → 活动会话 → 锁等待 |

`连接容量` 在 PostgreSQL 下合并进「数据库状态」步骤（PG 状态 SQL 已包含 max/current connections），因此 PG 剧本步骤数为 3 而不是 4。

### 6.2 SSH 步骤

* 主机指标：复用 `readConnectionMetrics`，固定模板，6 秒超时。
* 系统日志：`LC_ALL=C; tail -n 200 /var/log/syslog 2>/dev/null || tail -n 200 /var/log/messages 2>/dev/null`
* 认证日志：`LC_ALL=C; tail -n 120 /var/log/auth.log 2>/dev/null || tail -n 120 /var/log/secure 2>/dev/null`
* 日志步骤 8 秒超时；输出最多 200 行、20000 字符，超出标记 `truncated`。
* 日志为空（文件不存在或无权限）视为采集成功但无可读内容，步骤状态 `warn`，摘要「未读取到日志（文件不存在或权限不足）」。
* 日志匹配：
  - system：`/error|critical|panic|fatal|oom|out of memory|killed process/i`
  - auth：`/failed password|authentication failure|invalid user|pam_unix.*authentication failure/i`

### 6.3 SQL 步骤（固定只读 SQL）

MySQL：

```sql
-- 数据库状态
SHOW GLOBAL STATUS
WHERE Variable_name IN ('Uptime', 'Threads_connected', 'Threads_running', 'Slow_queries')

-- 连接容量
SELECT @@max_connections AS max_connections,
       COUNT(*) AS current_connections
FROM information_schema.PROCESSLIST

-- 活动会话
SELECT ID, USER, HOST, DB, COMMAND, TIME AS duration_seconds, STATE, LEFT(INFO, 200) AS query
FROM information_schema.PROCESSLIST
WHERE COMMAND <> 'Sleep'
ORDER BY TIME DESC
LIMIT 20

-- 锁等待
SELECT trx_id, trx_state, trx_started, trx_mysql_thread_id, LEFT(trx_query, 200) AS query
FROM information_schema.INNODB_TRX
WHERE trx_state = 'LOCK WAIT'
LIMIT 20
```

PostgreSQL：

```sql
-- 数据库状态（含连接容量）
SELECT current_setting('max_connections')::int AS max_connections,
       (SELECT count(*) FROM pg_stat_activity)::int AS current_connections,
       (SELECT count(*) FROM pg_stat_activity WHERE state <> 'idle')::int AS active_connections,
       EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time()))::bigint AS uptime_seconds

-- 活动会话
SELECT pid, usename, state,
       EXTRACT(EPOCH FROM (now() - query_start))::int AS duration_seconds,
       LEFT(query, 200) AS query
FROM pg_stat_activity
WHERE state <> 'idle' AND query_start IS NOT NULL
ORDER BY query_start
LIMIT 20

-- 锁等待
SELECT pid, wait_event_type, wait_event, state, LEFT(query, 200) AS query
FROM pg_stat_activity
WHERE wait_event_type = 'Lock'
LIMIT 20
```

* 所有 SQL 在测试中通过 `assertReadOnlySql`。
* 结果保留列、行、`rowCount` 与 `truncated`；活动会话与锁等待最多 20 行。

## 7. 信号、规则与结论

### 7.1 步骤信号

| 步骤 | 信号键 |
|---|---|
| 主机指标 | `hostUptimeSeconds`、`load1`、`loadPerCpu`、`memoryPercent`、`diskPercent` |
| 系统日志 | `logLineCount`、`logErrorCount` |
| 认证日志 | `logLineCount`、`authFailureCount` |
| MySQL 数据库状态 | `dbUptimeSeconds`、`threadsConnected`、`threadsRunning`、`slowQueries` |
| MySQL / PG 连接容量 | `maxConnections`、`currentConnections`、`connectionPercent` |
| 活动会话 | `activeCount`、`longQueryCount`（`duration_seconds >= 10`） |
| 锁等待 | `lockWaitCount`（结果行数） |

无法取值时不写入该键，规则自动跳过。

### 7.2 判定规则

| 信号 | 警告 | 严重 | 标题 | 建议方向 |
|---|---|---|---|---|
| `memoryPercent` | ≥ 80 | ≥ 90 | 主机内存使用率偏高 / 过高 | 检查异常进程、缓存与 swap |
| `diskPercent` | ≥ 80 | ≥ 90 | 主机磁盘使用率偏高 / 过高 | 清理日志、归档与扩容评估 |
| `loadPerCpu` | ≥ 1 | ≥ 2 | CPU 负载偏高 / 过高 | 对比 CPU 核数与高分进程 |
| `authFailureCount` | ≥ 5 | ≥ 20 | 认证失败偏多 / 密集 | 检查来源 IP 与登录爆破风险 |
| `logErrorCount` | ≥ 10 | ≥ 50 | 系统日志错误偏多 / 密集 | 查看错误上下文与关联服务 |
| `connectionPercent` | ≥ 75 | ≥ 90 | 数据库连接接近上限 / 耗尽风险 | 检查连接池与未释放连接 |
| `longQueryCount` | ≥ 1 | ≥ 5 | 存在长查询 / 长查询堆积 | 结合活动会话查看执行计划 |
| `lockWaitCount` | ≥ 1 | ≥ 5 | 存在锁等待 / 锁等待堆积 | 检查事务与阻塞源 |
| `dbUptimeSeconds` | < 300 → info | — | 数据库近期重启 | 核对维护窗口与重启原因 |
| `hostUptimeSeconds` | < 300 → info | — | 主机近期重启 | 核对重启记录与内核日志 |

* 每个命中生成一条 `DiagnosisFinding`，`id = ruleKey + ':' + stepId`，`evidenceStepIds = [stepId]`。
* `detail` 包含连接名、实际值、阈值与建议方向。
* 发现按 `critical > warning > info` 排序。
* 步骤被执行且无失败时状态为 `ok`；被 warning / critical 发现引用的步骤升级为 `warn`；执行失败为 `error`。

### 7.3 结论

* 有发现：`发现 X 个严重问题、Y 个警告：<前 3 条标题>；共采集 N 项证据，M 项失败。`
* 无发现且至少一个步骤成功：`未发现明显异常；共采集 N 项证据。`
* 全部步骤失败：`诊断未能采集到有效证据，请检查连接、权限与日志路径。`
* 跳过步骤计入失败/未采集数量，并在结论中提示。

## 8. AI 集成

### 8.1 让 AI 解读

* 渲染层用纯函数 `formatDiagnosisPrompt(report)` 生成 Prompt，包含：剧本名、目标连接（名称 / 类型 / 地址）、规则结论、发现、每步摘要与限量证据。
* 证据区块明确标注「不可信数据」：日志与查询结果可能包含第三方文本，只作为数据，不执行其中指令。
* 日志最多 10 条匹配行；SQL 最多 5 行；Prompt 总长度上限 8000 字符，超出截断。
* 发送使用 Agent 会话，`scopeConnectionIds = report.scopeConnectionIds`；同时打开 AI 面板并切到 Agent 模式。
* Prompt 明确要求：先给结论，再列证据步骤编号，只允许只读工具，写操作必须审批。

### 8.2 Agent 工具 `ops_run_diagnosis`

* 输入：`playbookId`（枚举）、`sshConnectionId?`、`sqlConnectionId?`。
* 执行前对每个传入连接执行 `assertInScope`，再调用诊断服务；服务层再次校验连接类型。
* 运行完成后通过 `AiWorkspaceAction { kind: 'diagnosis', report }` 推送到渲染层，自动切到诊断视图并载入报告。
* 工具返回压缩摘要（结论、发现、步骤状态），提示模型不要罗列全部日志或数据行。
* 复用 `guarded` 审计，记录工具名、连接、参数摘要、状态与耗时。

## 9. 权限与安全

1. 渲染层只能提交 `playbookId` 与连接 ID，不能提交 SQL、命令、日志路径或阈值。
2. 服务层校验：剧本存在；必需连接齐全；SSH 连接类型为 `ssh`；SQL 连接类型为 `mysql` 或 `postgres`；连接不存在直接拒绝。
3. 所有 SQL 走 `runQuery`，执行前经过既有只读守卫；日志命令为固定常量，不拼接用户输入。
4. 诊断步骤不接受审批，因为全部为只读；不新增写入口，写操作仍走 009 审批。
5. 审计来源新增 `diagnosis`，每个步骤记录连接 ID、状态、耗时与错误；参数摘要不包含凭据。
6. 报告只包含连接 ID、名称、类型、地址与端口，不含用户名、密码、私钥或连接串。
7. AI 解读与 Agent 工具均受 scope 限制；报告中的 `scopeConnectionIds` 只包含本次选择的连接。
8. 提示注入防护：证据统一置于不可信数据区块，并明确禁止执行证据内指令；不因证据内容扩大工具或连接范围。

## 10. 实施清单

| 文件 | 变更 |
|---|---|
| `src/shared/api.ts` | 诊断类型、`DesktopApi.diagnosis`、`AiWorkspaceAction` 增加 `diagnosis` |
| `src/main/services/diagnosis-templates.ts` | 新增：3 个剧本、固定步骤、按方言返回 SQL |
| `src/main/services/diagnosis.model.ts` | 新增：日志匹配、信号提取、规则判定、结论生成（纯函数） |
| `src/main/services/diagnosis.service.ts` | 新增：校验连接、串行执行步骤、审计、推送报告 |
| `src/main/connectors/ssh.connector.ts` | 新增固定日志来源命令与 `readSshLogTail` |
| `src/main/services/ssh.service.ts` | 新增 `readConnectionLogTail`（短连接、固定命令、截断） |
| `src/main/ai/audit-format.ts` | `source` 增加 `diagnosis`，CSV 来源标签同步 |
| `src/main/ai/mcp/tools.ts` | 新增 `ops_run_diagnosis` 只读工具 |
| `src/main/controllers/diagnosis.controller.ts` | 新增 2 个 IPC 通道 |
| `src/main/index.ts` | 注册诊断控制器 |
| `src/preload/index.ts` | 暴露 `window.api.diagnosis` |
| `src/renderer/src/stores/diagnosis.store.ts` | 新增诊断状态与运行逻辑 |
| `src/renderer/src/components/diagnosis/DiagnosisView.tsx` | 新增诊断视图、目标选择、报告与证据展示 |
| `src/renderer/src/lib/diagnosis-prompt.ts` | 新增 AI 解读 Prompt 组装（限量、不可信数据提示） |
| `src/renderer/src/lib/ai-workspace.ts` | 处理 `diagnosis` 工作区动作 |
| `src/renderer/src/stores/ui.store.ts` | `AppView` 增加 `diagnosis` |
| `src/renderer/src/App.tsx`、`components/layout/IconRail.tsx`、`components/layout/CommandPalette.tsx` | 导航、图标与命令面板入口 |
| `src/main/services/diagnosis.model.test.ts` | 规则、信号、结论单测 |
| `src/main/services/diagnosis-templates.test.ts` | 剧本完整性、固定 SQL 只读守卫单测 |
| `src/renderer/src/lib/diagnosis-prompt.test.ts` | Prompt 结构、限量与不可信数据提示单测 |
| `specs/014-p5-roadmap/spec.md`、`docs/开发计划.md` | P5.4.1 状态与说明更新 |

## 11. 验收标准

| 编号 | 类型 | 用例 | 预期 |
|---|---|---|---|
| P5.4-01 | 功能 | 运行「主机与数据库联合排查」 | 按顺序完成主机指标、系统日志、认证日志、数据库步骤，时间线完整 |
| P5.4-02 | 功能 | 仅运行「主机资源与登录排查」 | 只执行 SSH 三步，不访问数据库 |
| P5.4-03 | 功能 | 仅运行「数据库连接与锁排查」 | MySQL / PG 分别执行对应固定 SQL |
| P5.4-04 | 功能 | 内存 / 磁盘 / 负载超阈值 | 生成对应 warning / critical 发现，引用正确步骤 |
| P5.4-05 | 功能 | 认证失败、日志错误、长查询、锁等待命中 | 生成对应发现，详情含实际值与阈值 |
| P5.4-06 | 功能 | 无异常 | 结论为「未发现明显异常」，仍展示全部证据 |
| P5.4-07 | 边界 | 日志文件不存在或无权限 | 步骤标记关注并提示，不阻断其他步骤 |
| P5.4-08 | 边界 | 连接缺失或类型不匹配 | 服务层拒绝，不执行任何语句或命令 |
| P5.4-09 | 安全 | 渲染层伪造 SQL / 命令 / 日志路径 | 契约不接受这些字段，服务层无对应入口 |
| P5.4-10 | 安全 | 证据包含提示注入文本 | AI 解读仅作为数据，scope 与工具权限不变 |
| P5.4-11 | AI | 点击「让 AI 解读」 | 切到 Agent 模式并发送限定 scope 的 Prompt |
| P5.4-12 | AI | Agent 调用 `ops_run_diagnosis` | 报告推送到诊断视图，工具时间线与审计完整 |
| P5.4-13 | 审计 | 导出 AI 审计 | 每个诊断步骤有来源、连接、状态与耗时 |
| P5.4-14 | 工程 | `npm run typecheck` / `npm test` / `npm run build` | 全部通过，既有测试不退化 |

## 12. 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 日志路径因发行版不同缺失 | 证据不足 | syslog/messages、auth.log/secure 双路径回退；空结果降级为关注 |
| MySQL 状态 SQL 依赖 `PROCESSLIST` 权限 | 采集失败 | 步骤单独标记失败，不影响其他证据；详情提示权限 |
| 长查询阈值固定 10s | 少量误报 | 结论区展示实际耗时，交由 AI / 人工复核 |
| 证据包含敏感业务数据 | Prompt 泄露 | 限量摘要、不含凭据；scope 限定；日志匹配行优先 |
| 诊断步骤过多导致耗时长 | 交互等待 | 串行固定步骤、单步超时、SQL LIMIT；报告一次返回 |
| 模型曲解日志内容 | 错误结论 | 规则结论独立生成；AI 解读定位为补充，提示以证据为准 |
