# 015 任务清单

- [x] T1 安装 `pg` 与 `@types/pg`，`apps/desktop/package.json` 记录依赖。
- [x] T2 新增 `src/main/connectors/postgres.connector.ts`：测试连接、只读查询、500 行截断、15s 超时、值归一化、中文错误、会话 `default_transaction_read_only=on`。
- [x] T3 扩展类型与连接服务：`ConnectionType` 含 `postgres`；`validate` / `testConnection` 支持 PG 且强制只读；`connection-io` 导入导出支持并强制只读。
- [x] T4 查询服务按类型分发：`runQuery` 支持 PG；`planQuery` 对 PG 只读放行、写语句拒绝；`query:write` / `query:batch` 保持 MySQL 专用且有明确错误。
- [x] T5 界面接入 PostgreSQL：连接对话框 4 类型磁贴与只读说明；连接树 / 命令面板 / 欢迎页可打开 PG SQL Tab；`SqlTab.dialect` 与标题；`conn-icon-postgres` 样式。
- [x] T6 AI 接入 PostgreSQL：新增 `ops_postgres_query`；`ops_list_connections` / `ops_render_chart` 描述更新；`ai-workspace` / `ai.store` 允许 postgres 落工作区。
- [x] T7 测试补充：`connection-io.test` 覆盖 postgres；新增 `postgres.connector.test.ts`（错误映射/归一化）；PG 集成测试默认 skip。
- [x] T8 验证与收尾：`npm run typecheck`、`npm test`、`npm run build` 通过。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：122 passed / 19 skipped（新增 PG 单元测试 6 条，PG 集成测试 4 条默认跳过）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] PostgreSQL 真实实例手工验收（P5.1-01 至 P5.1-12，待提供测试库后执行）。
