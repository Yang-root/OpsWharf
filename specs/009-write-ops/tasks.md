# 009 任务清单

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 契约扩展 | `shared/api.ts` 新增写操作类型与 `DesktopApi` 方法；`AiApprovalRequest.detail`；preload 暴露 `query.impact` / `query.write` / `redis.analyze` / `redis.write` / `ai.exportAudit` | 完成 |
| T2 | SQL 写守卫 | 新增 `sql-write-guard.ts`；导出 `stripSqlComments` 复用；单测覆盖允许与拒绝路径 | 完成（5 项用例） |
| T3 | MySQL 写执行 | `estimateMysqlWriteImpact`、`runMysqlWrite`；`planQuery` / `runWriteQuery` / `executeMysqlWrite`；只读连接与确认文本校验；本地写审计 | 完成 |
| T4 | Redis 写守卫 | 新增 `redis-write-guard.ts`；白名单、危险命令、键提取、`planRedisCommand`；单测覆盖 | 完成（7 项用例） |
| T5 | Redis 写执行 | `executeRedisWrite`、`analyzeCommand`、`writeCommand`；只读与确认校验；本地写审计 | 完成 |
| T6 | Agent 写工具与审批 | engine `requestAgentApproval`（无 UI/超时立即拒绝）；`ops_mysql_write` / `ops_redis_write`；审批感知审计；MCP `readOnlyHint` 按工具输出 | 完成（待端到端验收） |
| T7 | 审计扩展与导出 | `AiAuditEntry` 新字段；`buildAuditCsv`；`audit-export.ts` 保存对话框；`ai:exportAudit`；CSV 单测 | 完成（2 项用例） |
| T8 | SQL / Redis 界面确认 | 工作区 store 写流程；确认弹窗（语句、预估、连接名输入）；成功/失败提示；Redis 写后刷新 | 完成（待手工验收） |
| T9 | AI 面板 | 审批详情预览；导出审计按钮与结果提示 | 完成（待手工验收） |
| T10 | 验证与归档 | typecheck / test / build 通过；P4-01 至 P4-07 手工清单执行；`test-report.md` 归档；更新 P3 报告关于写工具的说明 | 进行中（自动通过，人工待验收） |

## 依赖与顺序

- T1 → T2/T4 → T3/T5 → T6 → T7 → T8/T9 → T10。
- T6 依赖 T3/T5 的服务函数；T8 依赖 T1 的 preload 契约。

## 验证记录

- `npm run typecheck`：通过。
- `npm test`：83 passed / 15 skipped；新增 sql-write-guard 5 项、redis-write-guard 7 项、audit CSV 2 项。
- `npm run build`：通过（main 107.73 kB / preload 2.75 kB / renderer 1999.81 kB）。
- P4-01 至 P4-07 手工用例与真实库写操作待人工执行，见 `test-report.md`。
