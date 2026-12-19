# 102 Copilot 支持 MongoDB / Redis 独立上下文

2026-12-19 · 在保持 Copilot「不连服务器、不挂 MCP 工具、不执行操作」边界下，为已有 MongoDB、Redis 标签页补齐只读上下文、提示词规则与界面展示。

## 背景

- 当前 Copilot 仅在激活 SQL 标签页时传递上下文，MongoDB / Redis 标签页虽然已存在，但上下文为空。
- 需求：保留独立标签页，不合并为 SQL 编辑器，只扩展 Copilot 上下文协议与 Prompt。
- 安全边界：Copilot 只接收渲染层当前标签页的只读快照，不发送凭据、不发送 Mongo 查询结果文档、不发送 Redis 键值内容与完整命令输出。

## 行为

1. **上下文契约**：`AiWorkspaceContext` 改为按 `kind` 区分的联合类型：
   - `sql`：保持现有字段（`connectionId/sql/selection/error`）；
   - `mongodb`：`connectionId/database/collection/operation/input/field/skip/limit/error`；
   - `redis`：`connectionId/db/pattern/command/selectedKey/selectedType/selectedTtl/error`。
2. **前端上下文收集与展示**：
   - SQL 标签保持原逻辑；
   - Mongo 标签从 store 中当前 database/collection/operation/input/field/skip/limit/error 组装；
   - Redis 标签从 store 中的只读上下文快照组装；RedisWorkspace 同步 db、pattern、命令输入、选中键的类型/TTL 与错误，不同步键值内容与命令输出行；
   - Copilot 底部标签按当前标签显示：`MySQL/PostgreSQL/SQLite · 连接/标题`、`MongoDB · 库/集合`、`Redis · dbX`，无上下文时显示「未关联工作区上下文」；
   - Copilot 快捷问题按 SQL / MongoDB / Redis 分别展示；
   - 发送提醒按上下文说明可能发送的字段，并明确不发送结果文档或键值内容。
3. **主进程上下文与 Prompt**：
   - `copilot.ts` 只在 `kind === 'sql'` 时读取表结构；Mongo/Redis 仍读取连接元数据用于知识库范围与连接信息展示，不读取任何凭据；
   - `composeCopilotPrompt` 增加 MongoDB / Redis 当前上下文段，所有动态文本经 `maskSensitive` 与长度截断；
   - MongoDB 规则：只读 find/aggregate/count/distinct；禁止 `$out`、`$merge`、`$function`、`$accumulator`、`$where`；不编造字段/索引/结果数据；需要字段结构时提示在对象浏览查看或切 Agent；不自动执行，建议放入 ```json 代码块供复制；
   - Redis 规则：只允许只读白名单命令，禁止写命令、`KEYS`、`FLUSHALL`/`FLUSHDB`、`CONFIG`、`EVAL`、多命令拼接等；无法确认 key 时先说明；不编造键值内容；不自动执行，建议放入 ```redis 代码块供复制；
   - SQL 原有防猜字段规则、SQL 规范、知识库与记忆注入保持；
   - Mongo/Redis 上下文中即使模型输出 ```sql 代码块，也不触发 Copilot 的 SQL 建议卡片/自动执行，避免把 SQL 发到非 SQL 连接。
4. **执行边界**：Copilot 对 Mongo/Redis 只生成只读建议，不自动执行；实际查询/命令仍需用户在 Mongo/Redis 工作区点击执行并走现有只读守卫。

## 验收

| 编号 | 验收条件 |
|---|---|
| B1 | Mongo 标签向 Copilot 传递数据库/集合/操作/输入/分页/错误，不传结果文档 |
| B2 | Redis 标签向 Copilot 传递 db/pattern/命令输入/选中键类型与 TTL/错误，不传键值和命令输出行 |
| B3 | Prompt 对 MongoDB、Redis 输出专用只读规则与代码块提示，不包含 SQL 防猜字段/SQL 规范段，不下发自动执行要求 |
| B4 | Mongo/Redis 对话不触发 SQL 建议卡片/自动执行 |
| B5 | 界面标签、快捷问题与发送提醒按上下文变化 |
| B6 | 类型检查、隔离构建、全量非集成测试通过 |
