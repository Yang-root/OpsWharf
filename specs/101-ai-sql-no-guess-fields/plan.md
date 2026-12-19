# 101 实施计划

1. 修改 `main/ai/copilot-schema.ts`：
   - 抽取 `normalizeTableName`（去 `t_`/`tb_`/`tbl_` 前缀）与 `normalizeTableComment`（去尾部 表/信息/记录/数据/列表）；
   - `pickHintedTables` 仍先按原规则命中，再补充去前后缀核心词匹配，过滤过短核心词；
   - `formatSchemaBlock` 增加字段加载状态说明（已加载表、未加载/失败表、禁止猜字段）。
2. 修改 `main/ai/copilot-prompt.ts`：
   - 新增「防猜字段规则（必须遵守）」段；
   - 已有错误上下文时的 SQL 修正规则；
   - 无结构段兜底文案强化。
3. 修改 `main/ai/cross-module.ts`：在通用执行约定中加入写 SQL 前核对字段、无字段明细先 `SHOW COLUMNS` 且禁止猜列名。
4. 扩展 `copilot-schema.test.ts`、`copilot-prompt.test.ts`、`cross-module.test.ts` 覆盖新增规则。
5. 运行类型检查、隔离构建、全量非集成测试与导航走查，归档报告与文档。
