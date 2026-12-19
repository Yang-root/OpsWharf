# 102 Copilot 支持 MongoDB / Redis 独立上下文验收

2026-12-19 · [规格](spec.md) · [计划](plan.md) · [任务](tasks.md)

## 结论

代码、类型检查、隔离构建与全量非集成测试通过。Copilot 在保留「不连接服务器、不挂 MCP 工具、不执行操作」边界下，支持 SQL / MongoDB / Redis 三种标签页的只读上下文；MongoDB / Redis 建议不自动执行。

## 实现

- `shared/contracts/ai.ts`
  - `AiWorkspaceContext` 拆为 `sql` / `mongodb` / `redis` 联合类型；Mongo 携带连接、库/集合、操作、输入、去重字段、skip/limit、错误；Redis 携带连接、db、pattern、命令输入、选中键/类型/TTL、错误。
- `main/ai/copilot.ts`
  - 仅 `kind === 'sql'` 时读取表结构；Mongo/Redis 仍读取连接元数据用于知识库范围与连接信息展示，不读取凭据。
- `main/ai/copilot-prompt.ts`
  - 顶层提示按 SQL / MongoDB / Redis 给只读建议，保持「不连接任何服务器、不调用工具」。
  - MongoDB 段：当前库/集合、操作、```json 输入、分页、错误与只读规则（find/aggregate/count/distinct；禁止 `$out`、`$merge`、`$function`、`$accumulator`、`$where`）；输出 ```json 建议且明确应用不会自动执行。
  - Redis 段：db/pattern、选中键/type/TTL（`redisTtlLabel`）、```redis 命令输入、错误与只读规则（只读白名单、禁止写命令/`KEYS`/`FLUSHALL`/`FLUSHDB`/`CONFIG`/`EVAL`/`MONITOR`/`SUBSCRIBE` 与多命令拼接）；输出 ```redis 单条白名单命令且明确应用不会自动执行。
  - 非 SQL 上下文不输出 SQL 规范与防猜字段规则；所有动态上下文经 `maskSensitive` + 截断。
- `main/ai/mask.ts`
  - 新增 JSON/Mongo filter 带引号敏感字段脱敏（`"password": "xxx"`）与 Redis `AUTH` 参数脱敏。
- `renderer/stores/workspace.store.ts`、`renderer/components/workspace/RedisWorkspace.tsx`
  - `RedisTab` 增加只读 `copilot` 快照与 `updateRedisContext`；页面只同步 db、pattern、命令输入、选中键名/类型/TTL 与错误，不同步键值内容与命令输出行。
- `renderer/components/ai/AiPanel.tsx`
  - 按当前标签组装 SQL / MongoDB / Redis 上下文；底部上下文标签、快捷问题与发送提醒按类型切换，提示不发送结果文档或键值内容。
  - 非 SQL 上下文不提供 SQL 执行按钮。
- `renderer/stores/ai.store.ts`
  - `AiMessage` 记录 `contextKind`；仅 `undefined` 或 `'sql'` 才解析 SQL 建议并自动执行，非 SQL 消息不绑定 SQL 连接。

## 验证

在 `apps/desktop` 使用本地依赖，隔离构建输出为 `node_modules/.cache/opswharf-102/build`。

| 检查 | 结果 |
|---|---|
| npm run typecheck | 通过 |
| electron-vite build --outDir 隔离目录 | 通过 |
| npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3 | 175 个文件、1,419 项全部通过 |
| 定向 copilot-prompt / mask 测试 | 2 个文件、21 项通过（含新增 MongoDB、Redis 上下文与脱敏用例） |

## 未覆盖与说明

- 未调用真实模型验证模型是否严格按新规则输出；Prompt 规则、脱敏与上下文组装由单元测试覆盖。
- 未做界面自动化走查；101 已记录当前构建的 `smoke-navigation` 受并发渲染层 AI 面板改动影响。
- 主进程/预加载/渲染层改动需重启 `npm run dev` 生效。
- 回退：还原上述文件与测试，并移除 `specs/102-copilot-mongo-redis-context/` 即可。
