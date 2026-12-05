# 016 任务清单

- [x] T1 扩展共享契约：`QueryPageInfo`、`QueryResult.page`、`QueryPageInput`、`DesktopApi.query.page`。
- [x] T2 主进程分页：`query-page.ts` 包装/截断工具、`query:page` 控制器、preload 暴露。
- [x] T3 结果视图工具：`result-view.ts` 排序、筛选、可翻页判断，并补单元测试。
- [x] T4 工作区状态：`SqlTab` 新增 `lastSql` / `sort` / `filter` / `selectedCell` / `paging` / `pagingError` 与对应 action。
- [x] T5 SQL 工作区 UI：筛选栏、表头排序、单元格选中/复制、分页控件、导出可见行。
- [x] T6 验证：`npm run typecheck`、`npm test`、`npm run build` 通过。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：140 passed / 19 skipped（新增 result-view 11 条、query-page 7 条）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] 真实数据库手工验收（P5.2-01 至 P5.2-09，待 MySQL / PostgreSQL 测试库后执行）。
