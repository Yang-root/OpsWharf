# 027 任务清单

- [x] T1 spec 与任务清单：`specs/027-chart-enhancements/` 记录契约、规则、界面与验收。
- [x] T2 共享契约：`ChartType` 扩展、`ChartAggregation` / `ChartSort`、`ChartSpec` 新字段。
- [x] T3 数据层：`chart-data.ts` 聚合、排序、Top N、多序列、上限与回退，保留 `points` 兼容。
- [x] T4 渲染层：面积图 / 散点图、聚合 / 序列 / 排序 / Top 下拉、多序列绘制与图例、导出兼容。
- [x] T5 Agent 工具：`ops_render_chart` 新参数、校验、描述与返回。
- [x] T6 单元测试：聚合、排序、Top N、多序列、截断、回退与旧 spec 兼容。
- [x] T7 验证与文档：typecheck / test / build，更新 014 与 `docs/开发计划.md`。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：45 个测试文件、341 passed / 19 skipped；`chart-data.test.ts` 18 条。
- [x] `npm run build` 通过。
- [ ] 手工验收 P5.5-01 至 P5.5-08（待测试环境后执行）。
