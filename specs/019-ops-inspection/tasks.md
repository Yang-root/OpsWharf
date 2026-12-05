# 019 任务清单

- [x] T1 共享契约：巡检类型、模板摘要、运行入参、报告、导出与 `DesktopApi.inspection`。
- [x] T2 内置模板：四类连接共 10 个只读模板，SQL / Redis INFO / SSH 指标固定主进程。
- [x] T3 Redis 采集：新增固定 INFO 分区读取，不开放给命令控制台。
- [x] T4 巡检服务：模板校验、连接类型预校验、逐台串行执行、失败隔离与报告汇总。
- [x] T5 报告导出：JSON / Markdown 渲染与系统保存对话框。
- [x] T6 IPC 与 preload：`inspection:templates` / `run` / `exportReport` 白名单暴露。
- [x] T7 巡检 store：模板、选择、执行、导出与错误状态。
- [x] T8 巡检中心视图：模板分组、连接多选、执行区、汇总报告与结果表格。
- [x] T9 导航接入：IconRail、App 视图切换、命令面板入口。
- [x] T10 单元测试：模板唯一性、SQL 只读守卫、Redis INFO 解析。
- [x] T11 spec 与任务清单：`specs/019-ops-inspection/` 完整记录范围、契约与验收。
- [x] T12 验证与文档：typecheck / test / build 通过，更新路线图与开发计划状态。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：172 passed / 19 skipped（新增 inspection-templates 6 条）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] 真实 MySQL / PostgreSQL / Redis / SSH 手工验收（P5.3-01 至 P5.3-11，待测试环境后执行）。
