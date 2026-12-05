# 015 PostgreSQL 只读接入（P5.1）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 本 spec 覆盖 P5.1「多数据源扩展」的第一个增量：只读闭环。

## 1. 背景与目标

基础阶段只支持 MySQL 作为 SQL 数据源，连接类型固定为 `mysql | redis | ssh`。中级阶段从多数据源扩展开始，第一个增量选择 **PostgreSQL 只读**：

* 打通「建 PG 连接 → 测试连接 → SQL 工作区执行只读查询 → 结果/历史/导出/图表」完整闭环。
* AI Agent 新增 PostgreSQL 只读工具，结果继续落到工作区，聊天只保留结论。
* 写操作暂不支持：本阶段不引入 PostgreSQL 写路径、审批与审计语义，UI 明确标注只读。
* 为 P5.2 对象浏览器、P5.3 巡检模板、P5.4 诊断剧本提供第二类 SQL 数据源。

## 2. 范围（做 / 不做）

### 做

1. 连接管理新增 `postgres` 类型：新建、编辑、删除、测试连接、分组、导入/导出（不含密码）。
2. PG 默认端口 5432，默认库 `postgres`；连接强制只读，UI 不可关闭只读。
3. SQL 工作区复用：同一套 IPC `query:run` 按连接类型分发到 PG connector。
4. 查询结果：列名、行数、耗时、500 行截断、15 秒超时、值归一化、友好错误提示。
5. 查询历史、CSV / JSON 导出、结果图表对 PG 结果同样可用。
6. AI：新增 `ops_postgres_query`（只读）与工作区落点；`ops_render_chart` 可复用 PG 查询结果。
7. 安全双保险：语句守卫（单条 SELECT/SHOW/EXPLAIN/DESC）+ 会话级 `default_transaction_read_only = on`。
8. 文档：`docs/开发计划.md` 增加 P5 阶段与 P5.1 说明（已随 014 完成）。

### 不做（后续 spec）

* PostgreSQL 写操作（INSERT/UPDATE/DELETE/DDL）、审批与审计。
* PostgreSQL 批量多主机查询（批量窗口本阶段仅保留 MySQL / SSH）。
* PostgreSQL 对象树（库/表/字段浏览）、连接池、SSL 证书管理、SSH 隧道接入 PG。
* Redis / SSH 相关能力变更。

## 3. 用户故事

1. 作为运维，我可以创建一个 PostgreSQL 连接并测试，成功后出现在连接树，标记为只读。
2. 作为运维，我点击 PG 连接打开 SQL Tab，执行 `SELECT`，在结果表看到数据并导出 CSV。
3. 作为运维，我误输入 `UPDATE`，系统明确拒绝并说明 PG 当前只支持只读查询。
4. 作为运维，我让 AI 查询 PG 的慢查询/表容量，结果自动出现在工作区，聊天只给结论；需要时生成图表。
5. 作为运维，我重启应用后连接仍在，密码仍可解密使用；导出的连接配置不含任何凭据。

## 4. 界面与交互

### 4.1 连接对话框

* 类型磁贴从 3 个变为 4 个（`grid-cols-4`）：MySQL / PostgreSQL / Redis / SSH。
* PostgreSQL 默认端口 5432，切换类型时端口与数据库联动重置；数据库占位符 `postgres`。
* 只读复选框：PG 始终勾选且禁用，说明文案「PostgreSQL 当前仅支持只读查询，写操作将在后续版本提供。」
* 测试连接结果沿用现有成功/失败样式；错误信息为中文可读文案。

### 4.2 连接树 / 命令面板 / 欢迎页

* 连接类型标签与图标支持 `PostgreSQL`（复用 `Database` 图标，使用独立 `conn-icon-postgres` 配色）。
* 点击 PG 连接与 MySQL 一致：打开/复用 SQL Tab。
* 未保存密码提示对 PG 同样生效。
* 新建连接入口提示更新为「MySQL / PostgreSQL / Redis / SSH」。

### 4.3 SQL 工作区

* 头部图标与副标题按方言显示：`PostgreSQL · 连接名` 或 `MySQL · 连接名`。
* `SqlTab` 新增 `dialect: 'mysql' | 'postgres'`，由连接类型推导；复制 Tab 时继承。
* 只读徽标固定显示「只读」。
* 结果表格、历史、导出、图表逻辑不变。

### 4.4 批量与写操作

* 批量只读窗口候选连接仍只筛 MySQL / SSH，PG 不出现在列表中（本阶段明确不支持）。
* PG 连接执行写语句时：`query:impact` 直接拒绝，界面显示错误，不出现写确认弹窗。

## 5. 接口契约

无新增 IPC 通道，复用现有契约；仅扩展共享类型与运行时行为。

```ts
export type ConnectionType = 'mysql' | 'postgres' | 'redis' | 'ssh'

export interface SqlTab {
  // 既有字段...
  dialect: 'mysql' | 'postgres'
}
```

* `query:run`：按连接 `type` 分发；`postgres` 走 `runPostgresQuery`。
* `query:impact`：只读语句返回 `{ mode: 'read' }`；PG 写语句抛错「PostgreSQL 连接为只读，暂不支持写操作」。
* `query:write`、`query:batch`：保持 MySQL 专用；PG 明确拒绝。
* AI 工具：
  * `ops_postgres_query(connectionId, sql)`：只读查询，推送 `AiWorkspaceAction { kind: 'sql_result' | 'sql_error' }`，返回元数据摘要 + ≤10 行样例。
  * `ops_render_chart`：描述改为「MySQL / PostgreSQL 查询结果」，缓存键仍为 `connectionId`；错误提示补充 `ops_postgres_query`。
  * `ops_list_connections`：描述补充 PostgreSQL。

## 6. 数据模型

* `StoredConnection.type` 允许 `'postgres'`，其余字段不变；密码仍存系统加密存储（key 为连接 id）。
* `ConnectionPortable.type` 同步允许 `'postgres'`；导入非法类型仍整条跳过。
* PG 连接保存时强制 `readonly = true`（服务层归一化，不依赖界面）。

## 7. 权限与安全

1. 语句守卫：复用 `assertReadOnlySql`，只允许单条 `SELECT / SHOW / EXPLAIN / DESC`，拒绝注释绕过、多语句、`INTO OUTFILE`、`FOR UPDATE`、`SLEEP` 等。
2. 会话兜底：每个 PG 会话执行前设置 `SET default_transaction_read_only = on` 与 `SET statement_timeout = 15000`，即使守卫被绕过也无法写入。
3. 连接级：保存 PG 时强制只读；`query:write` / `executeMysqlWrite` 在服务层拒绝非 MySQL 连接。
4. 凭据：PG 密码只经 `getSecret` 读取，不进入渲染层、日志、审计参数；AI 工具不接收密码。
5. 错误信息：驱动原始堆栈不直接暴露，统一转换为中文提示（认证失败、库不存在、表不存在、连接拒绝、超时、DNS 失败）。

## 8. 验收标准

| 编号 | 类型 | 用例 | 预期 |
|---|---|---|---|
| P5.1-01 | 功能 | 新建 PostgreSQL 连接并测试 | 成功提示含耗时；连接进入树并标记只读；端口默认 5432 |
| P5.1-02 | 功能 | 错误密码 / 主机不可达 / 库不存在 | 中文提示明确，无原始堆栈 |
| P5.1-03 | 功能 | 重启应用后使用该连接 | 配置仍在，密码可解密，测试连接成功 |
| P5.1-04 | 功能 | 打开 PG 连接执行 `SELECT 1` / `SELECT now()` | SQL Tab 标题显示 PostgreSQL；结果列名、行数、耗时正确 |
| P5.1-05 | 功能 | 同连接多 Tab 查询 | 结果互不串台；复制 Tab 继承 dialect |
| P5.1-06 | 功能 | 1000 行结果 / 慢查询 | 截断至 500 行并提示；超过 15 秒返回超时错误 |
| P5.1-07 | 安全 | `UPDATE` / `INSERT` / `DROP` / 多语句 / 注释绕过 | 全部拒绝；不出现写确认弹窗；`query:write` 明确拒绝 |
| P5.1-08 | 安全 | 会话只读兜底 | 会话内 `default_transaction_read_only=on` 生效 |
| P5.1-09 | 功能 | PG 结果导出 CSV / JSON、查询历史、图表 | 与 MySQL 行为一致，中文不乱码 |
| P5.1-10 | 功能 | AI 调用 `ops_postgres_query` 与 `ops_render_chart` | 结果落到 SQL Tab / 图表视图；模型仅收到摘要与样例 |
| P5.1-11 | 功能 | 导出 / 导入包含 PG 的连接配置 | 可导出；导入后无密码，需重新填写 |
| P5.1-12 | 边界 | 批量只读窗口 | PG 连接不出现在候选中 |
| P5.1-13 | 工程 | `npm run typecheck` / `npm test` / `npm run build` | 全部通过，既有测试不退化 |

## 9. 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| `pg` 依赖增加安装包体积 | 打包体积上升 | 服务端依赖，增量可控；在安装记录中注明 |
| 全量结果先读入内存再截断 | 大结果内存压力 | 与 MySQL 现状一致；P5.2 引入 cursor / 分页 |
| PG 类型（numeric、json、数组）序列化 | 表格显示为字符串或 JSON | 统一归一化：bigint/Date/Buffer/对象转字符串 |
| 会话只读无法覆盖函数副作用 | 安全边界 | 只读事务 + 语句守卫 + 建议只读账号；不开放写工具 |
| 数据库账号本身可写 | 误操作风险 | 产品层强制只读；文档建议使用只读账号 |
