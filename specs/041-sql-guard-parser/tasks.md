# 041 任务拆分

> 每个任务 ≤ 1 天；完成标准必须可判定。状态：待开始 / 进行中 / 完成

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 定义词法契约 | `sql-lexer.ts` 导出 `SqlDialect` / `SqlTokenKind` / `SqlToken` / `tokenizeSql` / `splitStatements`，签名与 spec 一致；`npm run typecheck` 通过（函数体可先抛未实现） | 完成 |
| T2 | 实现字符串与引号标识符 | 单引号（`''` 转义）、MySQL 反斜杠、PG `E'...'`、`$tag$...$tag$`、`"x"` / `` `x` `` / `[x]`；未闭合输入抛错。`sql-lexer.test.ts` 对应用例通过 | 完成 |
| T3 | 实现注释与括号深度 | `--`、`#`（仅 mysql）、`/* */`（postgres 支持嵌套）；`(` `)` 维护 depth；注释不计入 depth。测试通过 | 完成 |
| T4 | 实现语句切分 | 仅 `depth===0` 的分号切分；`SELECT 'a;b'` 为 1 条；`SELECT 1; DROP TABLE x` 为 2 条；结尾分号与空白剔除 | 完成 |
| T5 | 重写只读守卫 | 首关键字判定、四项禁用项改为 token 级、新增 `pg_sleep`；返回值改为原文切片；spec 的 P1–P9 与 R8–R11 通过 | 待开始 |
| T6 | 重写写守卫 | 顶层 WHERE + WHERE 后非空；`SET note='no where here'`、`SET "where"=1`、`WHERE` 在括号内 三种全部拒绝；`isWriteSql` 同步改；R1–R5 通过 | 待开始 |
| T7 | `stripSqlComments` 词法化 | 保留字符串与标识符内容；`SELECT 'a#b'` 原样；`sql-optimize.model.ts:356` 回归通过 | 待开始 |
| T8 | 调用点传入方言 | `query.service.ts`（6 处）、`dashboard.service.ts`、`sql-optimize.model.ts` 按连接 `type` 映射；无遗漏（逐项核对清单）；补一条 PG `SELECT a # b FROM t` 不被截断的用例 | 待开始 |
| T9 | 测试矩阵补齐 | spec 中 P1–P9、R1–R15 全部落地；未闭合输入 3 例（字符串/块注释/dollar-quote）各有断言 | 待开始 |
| T10 | 回归与验收记录 | `typecheck` / `build` / `test` 全绿（415 例不退化）；逐条勾 spec 验收表；写 `test-report.md`，其中说明返回原文这一行为变更的影响面 | 待开始 |

## 依赖顺序

T1 → T2/T3（可并行）→ T4 → T5/T6（可并行，均依赖 T4）→ T7 → T8 → T9 → T10。

T7 与 T8 可并行；T9 必须在 T5–T8 之后，因为它要覆盖最终行为。

## 历史遗留用例的处理

`sql-guard.test.ts` 与 `sql-write-guard.test.ts` 现有 13 例已逐条核对（2026-12-05）：三处断言 `statement` 的用例输入都不含注释（`INSERT INTO users ...`、`update users set name = "x" where ...`、`DELETE FROM users WHERE ...`），返回原文与返回剥注释文本结果相同；注释前缀用例（`/* SELECT */ DELETE ...`）用的是 `toMatchObject({ kind: 'delete' })`，不检查文本。**因此本次行为变更不会使任何现有断言失败**，T10 只需在 test-report 中记录变更，不需要改历史断言。
