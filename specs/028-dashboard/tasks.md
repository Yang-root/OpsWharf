# 028 任务清单

- [x] T1 spec 与任务清单：`specs/028-dashboard/` 记录契约、主进程、界面与验收。
- [x] T2 共享契约：`DashboardWidget`、`DashboardState`、`DashboardWidgetInput`、`DashboardSaveResult`、`DesktopApi.dashboard`。
- [x] T3 主进程：模型、仓储、服务、控制器与注册（只读 SQL 校验、去重、上限、排序）。
- [x] T4 preload 与类型：暴露 `dashboard` 命名空间，保持白名单。
- [x] T5 渲染层导航：`AppView` 增加 dashboard、IconRail 入口、App 渲染、命令面板。
- [x] T6 仪表盘 store 与视图：加载、刷新（单卡 / 全部 / 自动）、重命名、排序、删除、错误隔离。
- [x] T7 图表收藏接线：`ResultChart` 紧凑模式与收藏按钮，`SqlWorkspace` 传入已执行 SQL。
- [x] T8 测试与验证：模型单测、typecheck / test / build，更新 014 与 `docs/开发计划.md`。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：46 个测试文件、351 passed / 19 skipped；`dashboard.model.test.ts` 10 条。
- [x] `npm run build` 通过。
- [ ] 手工验收 P5.5.2-01 至 P5.5.2-08（待测试环境后执行）。
