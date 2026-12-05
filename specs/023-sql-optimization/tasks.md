# 023 任务清单

- [x] T1 spec 与任务清单：`specs/023-sql-optimization/` 记录范围、契约、规则与验收。
- [x] T2 共享契约：优化类型、`DesktopApi.sqlOptimize`、`AiWorkspaceAction.sql_optimization`。
- [x] T3 纯逻辑层：SELECT 校验、MySQL / PG EXPLAIN 解析、列提取、建议规则、计划对比。
- [x] T4 连接器：MySQL `EXPLAIN FORMAT=JSON` 与 PostgreSQL 只读 JSON EXPLAIN。
- [x] T5 服务与 IPC：分析 / 对比服务、控制器注册、preload 暴露。
- [x] T6 Agent 集成：`ops_explain_query` 与 `ops_compare_sql_plans` 只读工具、scope 校验、工作区推送。
- [x] T7 渲染层 store：优化报告、运行态、对比状态与动作。
- [x] T8 优化面板：概览、节点、警告、建议 DDL、候选对比、错误与复制。
- [x] T9 SQL 工作区入口：优化按钮、面板挂载、浮层互斥。
- [x] T10 AI 解读：Prompt 组装（限量、不可信数据提示）与发送。
- [x] T11 工作区动作：`sql_optimization` 打开对应 Tab 并载入报告 / 对比。
- [x] T12 单元测试：解析、建议、列提取、对比、SELECT 守卫、Prompt。
- [x] T13 验证与文档：typecheck / test / build 通过，更新路线图与开发计划状态。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：267 passed / 19 skipped（新增 sql-optimize.model 18 条、sql-optimize-prompt 5 条）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] 真实环境手工验收（P5.4-15 至 P5.4-27，待测试环境后执行）。
