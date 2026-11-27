# 009 技术方案

## 分层与文件

| 层 | 文件 | 职责 |
|---|---|---|
| Shared | `src/shared/api.ts` | 写操作类型、通道契约、`AiApprovalRequest.detail` |
| Model | `src/main/connectors/mysql.connector.ts` | `estimateMysqlWriteImpact`、`runMysqlWrite` |
| Model | `src/main/connectors/redis.connector.ts` | `executeRedisWrite` |
| Model | `src/main/services/sql-guard.ts` | 导出 `stripSqlComments` 供写守卫复用 |
| Guard | `src/main/services/sql-write-guard.ts` | `assertWriteSql` |
| Guard | `src/main/services/redis-write-guard.ts` | `assertWriteRedisCommand`、`planRedisCommand` |
| Controller | `src/main/services/query.service.ts` | `planQuery`、`runWriteQuery`、`executeMysqlWrite`、审计 |
| Controller | `src/main/services/redis.service.ts` | `analyzeCommand`、`writeCommand`、只读校验、审计 |
| Controller | `src/main/controllers/query.controller.ts` | `query:impact`、`query:write` |
| Controller | `src/main/controllers/redis.controller.ts` | `redis:analyze`、`redis:write` |
| Controller | `src/main/controllers/ai.controller.ts` | `ai:exportAudit` |
| AI | `src/main/ai/engine.ts` | `requestAgentApproval`，审批带 `detail` |
| AI | `src/main/ai/mcp/tools.ts` | `ops_mysql_write`、`ops_redis_write`、审批感知审计 |
| AI | `src/main/ai/mcp/server.ts` | `McpToolDefinition.write` → `readOnlyHint` |
| AI | `src/main/ai/audit-format.ts` | 扩展审计字段、`buildAuditCsv` |
| AI | `src/main/ai/audit-export.ts` | 读取 JSONL、保存 CSV |
| Preload | `src/preload/index.ts` | 新增 5 个方法 |
| View | `src/renderer/src/stores/workspace.store.ts` | SQL 写流程状态、只读标记 |
| View | `src/renderer/src/components/workspace/SqlWorkspace.tsx` | 写确认弹窗、结果提示 |
| View | `src/renderer/src/components/workspace/RedisWorkspace.tsx` | 命令分类、写确认弹窗、写后刷新 |
| View | `src/renderer/src/components/ai/AiPanel.tsx` | 审批详情、导出审计按钮 |
| Test | `sql-write-guard.test.ts`、`redis-write-guard.test.ts`、`audit-format.test.ts` | 守卫与导出单测 |

## 关键决策

1. **写通道与读通道分离**：保留 `query:run` / `redis:command` 的只读语义，新增独立写通道。读取路径的既有安全保证不因写能力引入而弱化。
2. **主进程分类，渲染层只做展示**：`query:impact` 返回 `read | write`，避免渲染层用正则猜测语句类型；即使渲染层判断错误，写入口仍会二次校验。
3. **影响预估用 EXPLAIN**：不包装 `SELECT COUNT(*)`，避免改写 SQL 带来的语义偏差；EXPLAIN 失败时预估为 null，确认框仍显示原文，由用户决定是否继续。
4. **二次确认绑定连接名**：比固定口令更能防止「确认了另一台机器」；文本校验在服务层执行，且先于取密码与连接数据库。
5. **Agent 审批复用 008 的审批通道**：`askApproval` 增加 `detail`，写工具调用 `requestAgentApproval` 返回布尔；无 UI / 无客户端 / 超时立即拒绝。
6. **审计统一出口**：本地写由 service 记录，Agent 写由 MCP 包装层记录，字段结构一致；`approval` 由包装层跟踪，拒绝也落审计。
7. **Redis 白名单优先**：新增命令默认拒绝；危险命令给出明确中文原因，便于模型与用户理解。
8. **写后刷新**：Redis 写成功后由界面重新 SCAN 当前库，不依赖写命令返回值推断键状态。
9. **不引入新依赖**：CSV 生成沿用现有转义逻辑，复制到 `audit-format` 内的小函数，避免为一个导出引入库。
10. **工具只读标注**：`McpToolDefinition` 增加可选 `write: true`；`tools/list` 据此输出 `readOnlyHint`，让 DSH 与模型感知破坏性。

## 变更点

- `shared/api.ts`：新增 `SqlWriteKind`、`QueryImpactInput/QueryImpact`、`QueryWriteInput/QueryWriteResult`、`RedisCommandMode`、`RedisAnalyzeInput/RedisCommandPlan`、`RedisWriteInput/RedisWriteResult`；`DesktopApi` 增加 `query.impact`、`query.write`、`redis.analyze`、`redis.write`、`ai.exportAudit`；`AiApprovalRequest.detail?`。
- `sql-guard.ts`：`stripComments` 改为导出的 `stripSqlComments`（行为不变）。
- `mysql.connector.ts`：新增写执行与 EXPLAIN 预估，复用 `createClient`。
- `redis.connector.ts`：新增 `executeRedisWrite`，复用 `withClient` 与 `flattenReply`。
- `query.service.ts`：`planQuery` 先写守卫后读守卫；`runWriteQuery` 做确认文本校验；`executeMysqlWrite` 供 Agent 调用；审计统一 `appendAiAudit`。
- `redis.service.ts`：`resolveTarget` 拆为 `resolveConnection`（返回连接与目标）；`analyzeCommand` 不连接数据库；`writeCommand` 做只读与确认校验。
- `engine.ts`：`AskApprovalInput` 增加 `detail`；`createOpsTools` 增加 `requestApproval`；新增私有 `requestAgentApproval`。
- `tools.ts`：新增写工具与 `guardedWrite`；`ops_mysql_write` 内先预览再审批，`ops_redis_write` 同。
- `server.ts`：`tools/list` 的 `annotations.readOnlyHint` 按 `tool.write` 输出。
- `audit-format.ts`：`AiAuditEntry.source` 扩展、新增可选字段、`buildAuditCsv`。
- 渲染层：`SqlTab` 增加 `readonly`、`pendingWrite`、`writeNotice`、`writeBusy`；`run` 先 `impact`；新增 `confirmWrite`、`cancelWrite`。

## 验证步骤

在 `apps/desktop` 下执行：

```bash
npm run typecheck
npm test
npm run build
```

手工用例：P4-01 至 P4-07（见 spec 验收标准），至少覆盖：

1. 测试库执行 `UPDATE users SET name='x' WHERE id=1`，确认框显示预估行数，输入连接名后执行成功。
2. 同一语句输入错误确认文本，数据未变。
3. 只读连接执行写 → 拒绝。
4. `UPDATE users SET name='x'`（无 WHERE）、`DROP TABLE`、`DELETE FROM t; SELECT 1` → 拒绝。
5. Agent 请求写操作，审批面板显示 SQL；拒绝 → 工具报错且数据未变；不处理 60s → 自动拒绝。
6. 导出审计 CSV，检查列与中文。
7. Redis `SET k v` 确认后写入；`FLUSHALL` / `KEYS *` / `CONFIG GET *` 拒绝。

## 风险

- EXPLAIN 预估与实际偏差，文案已标注「预估」。
- 写工具接入后，P3 的「写工具默认不在工具表」结论失效；在 tasks 中同步修订 P3 测试报告说明。
- 审计文件持续增长，012 处理轮转。
- 本地写与 Agent 写并发时审计按行追加，无锁；JSONL 追加在单进程内串行，风险可接受。
