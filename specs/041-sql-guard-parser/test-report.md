# 041 阶段测试报告

> 执行日期：2026-12-05　　执行方式：自动验证 + 2026-12-07 真实库回归
> 结论：**自动验证与 D2 真实库回归通过**

## 环境

| 项 | 值 |
|---|---|
| 系统 | Windows（Git Bash） |
| 应用版本 | ops-agent-desktop 0.1.0 |
| 用例总数 | 452 通过 / 25 跳过（跳过为需 Docker 的集成测试，与本次无关） |
| 新增用例 | 37（词法 22 + 只读守卫 9 + 写守卫 6；含对既有文件的追加） |

## 结果

### 自动检查

| 编号 | 检查 | 结果 |
|---|---|---|
| A1 | `npm run typecheck` | 通过 |
| A2 | `npm run build` | 通过（renderer 构建 1.25s） |
| A3 | `npm test` | 452 passed / 25 skipped |
| A4 | 既有守卫用例（原 13 例） | 全部通过，断言未修改 |
| A5 | `sql-optimize.model.test.ts`（18 例） | 全部通过（`stripSqlComments` 改为词法版后未退化） |

### spec 验收项

| 编号 | 输入 | 预期 | 结果 |
|---|---|---|---|
| P1 | `SELECT '#tag' AS t` | 原样通过 | 通过 |
| P2 | `SELECT 'a;b' AS x` | 单语句通过 | 通过 |
| P3 | `SELECT '/*'` / `SELECT '--'` | 原样通过 | 通过 |
| P4 | PG `#` 为运算符 | 不截断；顶层分号仍切分 | 通过 |
| P5 | `/*+ MAX_EXECUTION_TIME(1000) */` | 提示保留 | 通过 |
| P6 | PG `UPDATE ... WHERE id=$1 RETURNING id` | kind=update | 通过 |
| P7 | `INSERT INTO t VALUES ('a;b')` | 字符串内分号不切分 | 通过 |
| P8 | PG `DELETE ... USING ... WHERE` | kind=delete | 通过 |
| P9 | 结尾分号与首尾空白 | 已 trim | 通过 |
| R1 | `UPDATE users SET note='no where here'` | 拒绝：必须包含 WHERE | 通过 |
| R2 | `SET "where"=1` / `` `where` `` / `[where]` | 三种引号标识符均拒绝 | 通过 |
| R3 | `DELETE FROM users /* where */` | 拒绝 | 通过 |
| R4 | `UPDATE t SET a=(SELECT 1 WHERE 1=1)` | 拒绝（WHERE 在括号内） | 通过 |
| R5 | `UPDATE t SET a=1 WHERE` | 拒绝（WHERE 后无内容） | 通过 |
| R6 | `SELECT 1; DROP TABLE x` | 拒绝：单条语句 | 通过 |
| R8 | `... INTO OUTFILE '/tmp/x'` | 拒绝 | 通过 |
| R9 | PG `SELECT pg_sleep(10)` | 拒绝：pg_sleep | 通过 |
| R10 | `FOR UPDATE` | 拒绝 | 通过 |
| R11 | `LOCK IN SHARE MODE` | 拒绝 | 通过 |
| R12 | PG `DO $$ ... ; ... $$` | 拒绝（不是只读语句） | 通过 |
| R13 | `WITH x AS (DELETE ...) SELECT` | 仍拒绝 | 通过 |
| R14 | 未闭合字符串 / 块注释 / dollar-quote | 拒绝：无法解析 | 通过 |
| R15 | 空串 / 纯空白 / 纯注释 | 拒绝：SQL 不能为空 | 通过 |

## 行为变更

1. **守卫返回值改为原文切片**：`assertReadOnlySql` / `assertWriteSql` 不再返回剥注释后的文本，仅去掉结尾分号与首尾空白。执行语句与审计记录一致。
2. **`stripSqlComments` 改为词法版**：注释替换为空格，字符串与引号标识符内容保留。原实现会把 `SELECT '#x'` 截断成 `SELECT '`，`sql-optimize` 的 DDL 建议也建立在被改写的文本上。
3. **方言参数**：`assertReadOnlySql` / `assertWriteSql` / `isWriteSql` / `stripSqlComments` / `assertExplainableSql` 增加可选 `dialect`，缺省 `mysql`。调用点按连接类型传入（新增 `main/services/sql-dialect.ts`）。

## 实现过程中发现并修复的问题

**T5/T6 单独上线会开一个新洞。** 旧实现靠"抹掉 `#` 注释后再执行"掩盖了方言问题；改成返回原文后，PostgreSQL 连接上 `SELECT 1 # 1; DROP TABLE x` 会被 MySQL 规则判成单条，而原文（`#` 在 PG 是运算符）发给 PG 会执行两条语句。因此把 T8（调用点传方言）提前与 T5/T6 一起完成，`query.service` / `dashboard.service` / `sql-optimize` 全部改为先取连接、再按方言校验。

## 未完成

| 项 | 原因 | 处理 |
|---|---|---|
| 真实 MySQL / PostgreSQL / SQLite 连接下的手工回归 | 需要测试环境（D2 未定） | 阶段 0 集中验收时补做 |
| 界面侧文案与历史显示的人工确认 | 守卫无界面改动，仅返回文本含注释后可能变长 | 界面走查时确认截断展示正常 |

## 真实库回归（2026-12-07，D2）

| 连接 | 用例 | 结果 |
|---|---|---|
| MySQL 8.4（10000 用户 / 100000 订单） | `SELECT 1`、`users` 计数=10000 | 通过 |
| MySQL | 写操作 | 拒绝：“该连接为只读，禁止写操作” |
| MySQL | `INTO OUTFILE` | 拒绝 |
| MySQL | 注释前缀 `/* d2 */ SELECT …` | 通过（返回原文含注释） |
| PostgreSQL 16（orders=100000） | `SELECT` 计数 | 通过 |
| PostgreSQL | `pg_sleep` | 拒绝 |
| PostgreSQL | 写操作 | 拒绝 |
| SQLite（5000 订单） | `SELECT` 计数 | 通过 |
| SQLite | 写操作 | 拒绝：“SQLite 连接仅支持只读查询” |
| MySQL | `WITH … SELECT`（CTE） | 拒绝：符合 spec“不放开 WITH”的约定 |

集成测试（D2 环境变量）：532 passed / 6 skipped（Mongo 未启 URI）。

## 结论

自动验证与真实库回归通过，无 P0/P1 缺陷。返回原文与方言化守卫在 MySQL/PG/SQLite 上均符合预期。
