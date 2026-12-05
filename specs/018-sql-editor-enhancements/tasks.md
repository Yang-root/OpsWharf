# 018 任务清单

- [x] T1 格式化工具：接入 `sql-formatter`，按方言映射，异常回退原文，并补单元测试。
- [x] T2 脚本拆分工具：处理字符串、注释、标识符引号、dollar-quote 与转义，并补单元测试。
- [x] T3 收藏与模板模型：存储键、上限、增删、搜索、内置方言模板，并补单元测试。
- [x] T4 Tab 持久化模型：解析、序列化、上限、活动 Tab 校验，并补单元测试。
- [x] T5 收藏与模板弹层：收藏保存 / 删除、模板切换、搜索、回填编辑器。
- [x] T6 多语句脚本执行：全量写校验、顺序执行、首错停止、脚本结果选择与翻页同步。
- [x] T7 SQL 工作区接入：格式化按钮、收藏按钮、脚本执行文案、语句结果下拉框。
- [x] T8 Tab 会话恢复：启动恢复、序号续接、400ms 防抖持久化。
- [x] T9 验证与文档：typecheck / test / build 通过，更新路线图与开发计划状态。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：166 passed / 19 skipped（新增 sql-format 3 条、sql-split 6 条、sql-snippets 7 条、tab-persistence 5 条）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] 真实 MySQL / PostgreSQL 手工验收（P5.2-20 至 P5.2-30，待测试库后执行）。
