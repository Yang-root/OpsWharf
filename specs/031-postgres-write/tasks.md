# 031 任务清单

- [x] T1 编写 spec 与任务清单（`specs/031-postgres-write/`）
- [x] T2 PG 连接器：`runPostgresWrite`、`estimatePostgresWriteImpact`、`parsePostgresPlanRows`
- [x] T3 服务层：可写连接查找、PG 预览/执行、`planQuery` 分派、审计工具名
- [x] T4 连接策略与界面：PG 只读开关、Redis/SSH 强制只读、提示文案
- [x] T5 Agent：`ops_postgres_write` 工具、审批、治理白名单与浮层
- [x] T6 测试：计划解析、PG 守卫用例、治理白名单
- [x] T7 验证：`npm run typecheck`、`npm test`、`npm run build`；更新 014 与开发计划

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：48 passed / 2 skipped 个测试文件、367 passed / 19 skipped；新增 PG 计划解析 2 条、PG 守卫 2 条、治理白名单用例调整。
- [x] `npm run build` 通过。
- [ ] 手工验收 PGW-01 至 PGW-10（待 PostgreSQL 测试环境后执行）。
