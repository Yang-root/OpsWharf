# 029 任务清单

- [x] T1 spec 与任务清单：`specs/029-trends/`。
- [x] T2 数据层：`trend-data.ts` 按天分桶、运行状态 / 告警级别统计与范围过滤。
- [x] T3 图表组件：`TrendChart.tsx` 多折线、固定图例颜色、标签抽样与提示。
- [x] T4 趋势视图：汇总卡片、两个面板、加载 / 错误 / 空状态、刷新与范围持久化。
- [x] T5 导航：`AppView` 增加 trends、IconRail 入口、App 渲染、命令面板。
- [x] T6 单元测试：标签、运行 / 告警分桶、成功率、范围过滤。
- [x] T7 验证与文档：typecheck / test / build，更新 014 与 `docs/开发计划.md`。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：47 passed / 2 skipped 个测试文件、357 passed / 19 skipped；`trend-data.test.ts` 6 条。
- [x] `npm run build` 通过。
- [ ] 手工验收 P5.5.3-01 至 P5.5.3-06（待测试环境后执行）。
