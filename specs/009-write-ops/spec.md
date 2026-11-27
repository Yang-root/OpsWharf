# 009 写操作与审批（MySQL / Redis / Agent 写工具 / 审计导出）

## 背景与目标

P1/P2 建立了只读工作区，P3 让 Agent 能调用只读工具。用户验收指出「现在的阶段还达不到需求」：工具只能看不能改，AI 无法真正执行。本 spec 是 P4 核心，目标是把工作台升级为可安全执行变更：

- 本地 SQL 工作区可执行受限写语句，Redis 控制台可执行白名单写命令；
- 执行前给出影响预估，并要求输入连接名二次确认，避免误触生产；
- 只读连接在服务层一律拒绝写；
- Agent 获得写工具，但每次执行必须经界面审批；拒绝、超时或无界面时不执行；
- 本地写与 Agent 写统一写入审计日志，并可导出 CSV，满足「谁、在哪、做了什么、是否获批、结果如何」。

## 范围

**做**

- MySQL 写守卫：仅 INSERT / UPDATE / DELETE；单语句；UPDATE / DELETE 必须包含 WHERE；禁止 DDL、多语句、INTO OUTFILE / DUMPFILE、注释绕过。
- MySQL 影响预估：INSERT 记 1；UPDATE / DELETE 用 `EXPLAIN <statement>` 汇总 `rows` 作为预估影响行数，失败返回 null 但保留语句预览。
- Redis 写守卫白名单：
  `SET / SETNX / SETEX / PSETEX / MSET / MSETNX / APPEND / INCR / DECR / INCRBY / DECRBY / INCRBYFLOAT / GETSET / GETDEL / GETEX / DEL / UNLINK / EXPIRE / PEXPIRE / EXPIREAT / PEXPIREAT / PERSIST / RENAME / RENAMENX / MOVE / COPY / HSET / HSETNX / HDEL / HINCRBY / HINCRBYFLOAT / LPUSH / RPUSH / LPUSHX / RPUSHX / LPOP / RPOP / LSET / LTRIM / LINSERT / SADD / SREM / SPOP / SMOVE / ZADD / ZREM / ZINCRBY / ZPOPMIN / ZPOPMAX / PFADD / GEOADD / XADD / XDEL / XTRIM`
- Redis 永久禁用：`FLUSHALL / FLUSHDB / CONFIG / EVAL / EVALSHA / SCRIPT / FUNCTION / FCALL / KEYS / MONITOR / SUBSCRIBE / PSUBSCRIBE / PUBLISH / CLUSTER / MIGRATE / REPLICAOF / SLAVEOF / MODULE / ACL / CLIENT / DEBUG / SHUTDOWN / SAVE / BGSAVE / BGREWRITEAOF / WAIT / SYNC / PSYNC / FAILOVER / RESET` 及阻塞命令。
- 二次确认：界面弹窗展示语句 / 命令、预估影响与涉及键；输入与连接名称完全一致的文本后「确认执行」才可用。
- 只读连接拦截：`connection.readonly === true` 时，预览与执行都在服务层拒绝。
- Agent 写工具：`ops_mysql_write`、`ops_redis_write`。顺序为作用域校验 → 只读检查与预览 → 界面审批 → 执行；审批拒绝或 60s 超时返回失败，不执行。
- 审计扩展：`userData/ai-audit.jsonl` 增加 `approval?: 'allowed' | 'denied' | 'not_required'`、`confirmedBy?: string`，`source` 扩展为 `'agent' | 'user'`；本地写也记录。
- 审计导出：`ai:exportAudit` 读取 JSONL，导出 CSV（时间/来源/工具/连接 ID/状态/审批/确认人/耗时/参数/错误），带 BOM。

**不做**

- DDL（CREATE / ALTER / DROP / TRUNCATE / GRANT / REVOKE）
- 多语句、事务控制、批量写脚本
- Redis 事务（MULTI/EXEC）、管道、Lua
- SFTP、隧道、常驻监控 → 010
- 多 Tab / 历史持久化 / 批量多主机 → 011
- 打包发布 → 012

## 用户故事

1. 作为运维，我在测试库改一条数据：点击执行后先看到语句与预估影响行数，输入连接名确认后才真正执行，并看到影响行数。
2. 作为运维，我误把 UPDATE 写漏了 WHERE，或误触只读生产连接，系统直接拒绝，不产生任何变更。
3. 作为运维，我在 Redis 控制台想删除一个键，需要确认连接名；输入 FLUSHALL 会被直接拒绝。
4. 作为运维，我让 Agent 修复一条数据，AI 面板弹出审批，显示将要执行的 SQL；我点拒绝后 Agent 明确收到「用户拒绝」，数据库未变。
5. 作为安全负责人，我把审计记录导出为 CSV，能看到每次写操作是谁发起、是否经审批、影响结果。
6. 作为运维，我关闭 AI 面板或引擎未启动时，Agent 的写工具不会执行。

## 界面与交互

### SQL 工作区

- 点击「执行」后主进程先返回 `mode`：
  - `read`：沿用现有 `query:run` 流程。
  - `write`：不直接执行，弹出确认面板。
- 确认面板：遮罩居中，显示写类型（INSERT / UPDATE / DELETE）、语句、预估影响行数（无法预估时显示「无法预估」）、只读连接提示（如有）。
- 输入框提示「输入连接名 {name} 以确认」；文本与连接名（trim 后）完全一致时「确认执行」可用。
- 确认后执行；成功在工作区显示「已执行 UPDATE，影响 N 行，耗时 Xms」；失败显示可读错误，面板关闭。
- 取消 / 点击遮罩不执行。

### Redis 工作区

- 命令面板回车后先 `redis:analyze`：
  - `read`：沿用现有只读命令流程。
  - `write`：弹出与 SQL 一致的确认面板，额外显示涉及的键（最多 20 个）。
- 确认后执行；成功后自动重新扫描当前库，刷新键列表与键详情。
- 危险命令（FLUSHALL 等）在 analyze 阶段即报错，不弹确认框。

### AI 面板

- 审批条在标题下增加 `detail` 预览区（最多 10 行，可滚动），展示待执行 SQL / Redis 命令。
- 写工具审批只有「允许一次」与「拒绝」；60 秒倒计时后自动拒绝并追加系统提示。
- 面板标题栏新增「导出审计」按钮（Download 图标），导出成功 / 取消 / 失败在面板内以一行提示展示。

## 接口契约

| 通道 | 方向 | 参数 | 返回 |
|---|---|---|---|
| `query:impact` | invoke | `QueryImpactInput` | `QueryImpact` |
| `query:write` | invoke | `QueryWriteInput` | `QueryWriteResult` |
| `redis:analyze` | invoke | `RedisAnalyzeInput` | `RedisCommandPlan` |
| `redis:write` | invoke | `RedisWriteInput` | `RedisWriteResult` |
| `ai:exportAudit` | invoke | 无 | `ExportCsvResult` |
| `ai:event` | 主进程 → 渲染 | `approval` 事件带可选 `detail` | — |

```ts
export type SqlWriteKind = 'insert' | 'update' | 'delete'

export interface QueryImpactInput {
  connectionId: string
  sql: string
}

export interface QueryImpact {
  mode: 'read' | 'write'
  kind: SqlWriteKind | null
  /** 去注释、去结尾分号后的单条语句 */
  statement: string
  /** 仅写语句返回；INSERT 为 1，UPDATE/DELETE 为 EXPLAIN 估算；无法预估为 null */
  estimatedRows: number | null
}

export interface QueryWriteInput {
  connectionId: string
  sql: string
  /** 必须与连接名称完全一致（trim 后） */
  confirmText: string
}

export interface QueryWriteResult {
  kind: SqlWriteKind
  affectedRows: number
  durationMs: number
}

export type RedisCommandMode = 'read' | 'write'

export interface RedisAnalyzeInput {
  command: string
}

export interface RedisCommandPlan {
  mode: RedisCommandMode
  command: string
  /** 写命令涉及的键，最多 20 个，仅用于确认弹窗 */
  keys: string[]
}

export interface RedisWriteInput {
  connectionId: string
  db: number
  command: string
  confirmText: string
}

export interface RedisWriteResult {
  rows: string[]
  durationMs: number
}

export interface AiApprovalRequest {
  id: string
  title: string
  kind: string
  options: AiApprovalOption[]
  /** 待执行的 SQL / 命令预览，仅本地写工具审批使用 */
  detail?: string
}
```

- `query:impact` 对只读语句返回 `{ mode: 'read' }`，渲染层据此走原 `query:run`。
- `query:run` 保持只读，不接受写语句（P1 行为不变）。
- 确认文本不一致时 `query:write` / `redis:write` 抛出「确认文本与连接名称不一致，未执行」，不连接数据库。
- `ai:exportAudit` 无审计文件时导出仅含表头的 CSV。

## 数据模型

`userData/ai-audit.jsonl` 每行：

```ts
interface AiAuditEntry {
  at: string
  source: 'agent' | 'user'
  tool: string
  connectionId?: string
  status: 'ok' | 'error'
  durationMs: number
  args?: string
  error?: string
  approval?: 'allowed' | 'denied' | 'not_required'
  confirmedBy?: string
}
```

- 本地 SQL 写：`source: 'user'`，`tool: 'ui_mysql_write'`，`confirmedBy: 'local-user'`。
- 本地 Redis 写：`source: 'user'`，`tool: 'ui_redis_write'`。
- Agent SQL 写：`source: 'agent'`，`tool: 'ops_mysql_write'`，`approval: 'allowed' | 'denied'`，`confirmedBy: 'local-user'`。
- Agent Redis 写：`source: 'agent'`，`tool: 'ops_redis_write'`。
- 审计 CSV 列顺序固定：`时间,来源,工具,连接ID,状态,审批,确认人,耗时(ms),参数,错误`。

连接模型不变，继续使用 `connections.json` 的 `readonly` 标记。

## 权限与安全

1. 写守卫在主进程，是唯一权威；渲染层判断只用于决定是否弹确认框，不作为安全边界。
2. SQL 写守卫顺序：剥离注释 → 去结尾分号 → 单语句校验 → 首关键字必须 INSERT/UPDATE/DELETE → UPDATE/DELETE 必须含 WHERE → 禁 INTO OUTFILE/DUMPFILE。
3. Redis 写守卫：格式校验（长度、控制字符、`; | \` $(`）→ 危险命令显式拒绝 → 白名单与参数数量 → 区间类参数上限。
4. 只读连接在 `planQuery` / `runWriteQuery` / `analyzeCommand` / `writeCommand` 的服务层先于任何数据库连接拒绝。
5. 二次确认文本严格等于连接名（trim 后）；仅存在于本地 UI 路径，Agent 路径由界面审批替代。
6. Agent 写工具执行顺序：作用域校验（`assertInScope`）→ 只读检查与预览 → 审批 → 执行。任一步失败都不执行。
7. 审批在无窗口、无 ACP 客户端、会话已失效时立即返回拒绝；超时 60s 拒绝。
8. 审计参数先 `maskSensitive` 再截断 1000 字符；不记录结果集；审计写失败不阻断操作。
9. 写操作执行超时沿用连接器：MySQL 15s、Redis 10s；连接超时 10s / 8s。
10. 所有写工具在 MCP `tools/list` 中标记 `readOnlyHint: false`，只读工具保持 `true`。

## 验收标准

- [ ] `npm run typecheck`、`npm test`、`npm run build` 通过。
- [ ] SQL 写守卫单测覆盖：允许带 WHERE 的 UPDATE/DELETE、INSERT；拒绝无 WHERE、DDL、多语句、注释绕过。
- [ ] Redis 写守卫单测覆盖：白名单放行、FLUSHALL/CONFIG/EVAL/KEYS 拒绝、拼接字符拒绝、参数数量。
- [ ] 审计 CSV 单测覆盖列顺序与逗号/引号转义。
- [ ] P4-01 带 WHERE 的 UPDATE：展示预估行数，确认后执行，返回影响行数与耗时。
- [ ] P4-02 确认文本错误：不执行，数据库无变化。
- [ ] P4-03 只读连接执行写：拒绝并提示「该连接为只读，禁止写操作」。
- [ ] P4-04 无 WHERE 的 UPDATE/DELETE、DROP、多语句：全部拒绝。
- [ ] P4-05 Agent 写工具审批拒绝 / 超时：不执行，审计 `approval=denied`。
- [ ] P4-06 审计导出 CSV：包含来源、工具、连接、参数、审批、确认人、结果；Excel 打开中文不乱码。
- [ ] P4-07 Redis FLUSHALL / CONFIG / EVAL / KEYS：拒绝。
- [ ] Redis 写命令确认后生效，键列表自动刷新。

## 风险与待定

- `EXPLAIN` 的 `rows` 是估算值，JOIN 场景会偏大；界面统一标注「预估」，不承诺精确。
- mysql2 `affectedRows` 与实际变更行数在 `UPDATE` 未改值时可能不同；文案统一用「影响行数」。
- 审计文件暂无轮转与大小上限，012 打包阶段评估。
- 本 spec 显式改变 P3-08 的结论：Agent 工具表开始出现写工具，但必须经审批；需同步更新 P3 验收说明。
- 危险命令黑名单采用「白名单优先」，未知新命令默认拒绝，避免 Redis 版本升级后意外放开。
