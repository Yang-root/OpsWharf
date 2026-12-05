# 031 PostgreSQL 写操作（P5.1 后续）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 依赖：P4 写操作审批（009）、P5.1 PostgreSQL 只读接入（015）。

## 1. 背景与目标

015 只开放了 PostgreSQL 只读查询：连接服务强制 `readonly=true`，`query.service` 对 PG 写请求直接拒绝。本增量补齐 PG 写闭环，使本地 SQL 工作区与 Agent 都能在明确审批后执行单条 DML。

1. 放开 PostgreSQL 连接的只读开关：新建默认只读，用户可显式关闭；Redis / SSH 仍强制只读。
2. PG 连接器新增写执行与影响预估：执行单条 `INSERT / UPDATE / DELETE`，不计 BEGIN/COMMIT。
3. 服务层按连接类型分派 MySQL / PostgreSQL 写预览与执行；本地工作区复用现有确认弹窗（输入连接名）与成功提示。
4. Agent 新增 `ops_postgres_write`：执行前调用 `inspectPostgresWrite` 并请求审批，拒绝 / 超时 / 无界面一律不执行。
5. 审计工具名区分 `ui_postgres_write` / `ops_postgres_write`；治理白名单同步，可按工具禁用。
6. 只读查询、对象浏览、SQL 优化、批量报告等只读链路保持原样。

### 不做

* 不开放 DDL、`TRUNCATE`、`CALL`、`DO`、事务控制、多语句与 `COPY`。
* 不新增数据库对象编辑 UI，不做批量写、导入、迁移。
* 不改变 WHERE 判定规则（沿用 009 的文本匹配守卫）与确认文本规则。
* 不为 PostgreSQL 写提供回滚预览或执行历史重放。

## 2. 契约

不新增共享类型。复用：

* `QueryImpactInput / QueryImpact`：`mode='write'` 时携带 `kind / statement / estimatedRows`。
* `QueryWriteInput / QueryWriteResult`：`confirmText` 必须等于连接名称，结果返回 `kind / affectedRows / durationMs`。
* IPC 通道 `query:impact`、`query:write` 不变；渲染层无需新增字段。

## 3. 主进程

### 3.1 PostgreSQL 连接器（`postgres.connector.ts`）

* `runPostgresWrite(target, statement)`：创建非只读会话，设置 `statement_timeout`，执行单条语句，返回 `rowCount` 与耗时。
* `estimatePostgresWriteImpact(target, statement)`：在只读会话执行 `EXPLAIN (FORMAT JSON)`，读取根节点 `Plan Rows`；失败或结构异常返回 `null`（界面显示「无法预估」）。INSERT 也走 EXPLAIN，避免 `INSERT ... SELECT` 被低估为 1 行。
* 导出纯函数 `parsePostgresPlanRows(plan)` 便于单测，兼容 pg 直接返回对象与字符串两种形态。
* 只读查询 `runPostgresQuery` 仍设置 `default_transaction_read_only=on`，不受写能力影响。

### 3.2 服务层（`query.service.ts`）

* `findWritableSqlConnection`：允许 MySQL / PostgreSQL，其余类型报错；保留 `findWritableMysqlConnection` 供 MySQL 专用入口使用。
* `inspectPostgresWrite`：`assertWriteSql` + 连接类型/只读校验 + PG 影响预估；`inspectMysqlWrite` 仍只接受 MySQL。
* `planQuery`：写语句按连接类型分派预览；PG 不再报「只读，暂不支持写操作」。
* `executePostgresWrite`：Agent 工具执行入口，校验类型与只读后调用 `runPostgresWrite`。
* `runWriteQuery`：本地工作区入口，校验连接名后按类型执行；审计 `tool` 为 `ui_mysql_write` / `ui_postgres_write`。
* `runQuery / runQueryPage / runBatchQuery` 不变。

### 3.3 连接策略（`connection.service.ts`）

* `readonly`：Redis / SSH 强制 `true`；MySQL / PostgreSQL 使用用户输入。
* 已保存的 PG 连接保持原值；需要写操作时由用户编辑连接关闭只读，避免静默放宽。

## 4. 渲染层

* `ConnectionDialog`：MySQL / PostgreSQL 都可切换只读；Redis / SSH 勾选且禁用。
* 提示文案：MySQL / PostgreSQL 统一为「开启后仅允许 SELECT；写操作需要关闭只读并输入连接名确认」。
* SQL 工作区确认弹窗、只读提示、执行结果提示复用现有实现，不新增分支。

## 5. Agent 与治理

* `ops_postgres_write`：参数 `connectionId`、`sql`；`write: true`；描述明确单条 DML、WHERE 要求与审批。
* 审批标题显示 `执行 PostgreSQL UPDATE（预估影响 N 行）`；用户拒绝时抛错且不执行。
* `DENIABLE_WRITE_TOOLS` 增加 `ops_postgres_write`；治理浮层增加「PostgreSQL 写操作」。
* 审计沿用参数脱敏与截断；`approval`、`confirmedBy`、错误信息字段与 MySQL 写一致。

## 6. 安全边界

1. 单条 DML：守卫拒绝多语句、DDL、非 DML；`UPDATE / DELETE` 必须含 WHERE。
2. 只读连接在预览与执行两处拒绝；只读查询会话仍强制 `default_transaction_read_only=on`。
3. 本地写必须输入连接名；Agent 写必须界面审批，无界面 / 超时视为拒绝。
4. 不新增任意命令执行入口；不绕过 scope（Agent 连接仍受当前 prompt 作用域约束）。
5. 错误信息沿用 `toFriendlyMessage`，不向前端返回连接密码。

## 7. 验收

* **PGW-01** 新建 PG 连接默认只读，只读时执行 UPDATE 被拒绝并提示。
* **PGW-02** 关闭只读并输入正确连接名后，INSERT / UPDATE / DELETE 成功，提示影响行数与耗时。
* **PGW-03** 确认文本错误、连接类型为 Redis / SSH、或 SQL 为 DDL / 多语句时均不执行。
* **PGW-04** UPDATE / DELETE 无 WHERE 被拒绝；带 WHERE 正常。
* **PGW-05** 预估：可计划语句显示行数，EXPLAIN 失败显示「无法预估」且不阻断执行。
* **PGW-06** Agent 调用 `ops_postgres_write` 弹出审批，拒绝 / 超时 / 无界面不执行；允许后返回影响行数。
* **PGW-07** 治理中禁用 `ops_postgres_write` 后，Agent 调用被拒绝。
* **PGW-08** 审计记录包含 `ui_postgres_write` / `ops_postgres_write`、审批结果、确认人与错误。
* **PGW-09** MySQL 写、PG 只读查询、对象浏览、SQL 优化、批量报告无回归。
* **PGW-10** 提示注入防护用例仍通过：写工具仍需审批，scope 外连接不可写。
