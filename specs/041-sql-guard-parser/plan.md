# 041 技术方案

> 关联：[spec.md](./spec.md)

## 1. 方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A 自研词法器 | 把 `renderer/src/lib/sql-split.ts` 的字符状态机移植到主进程，扩展为输出 token 流（含 offset 与括号深度） | 无新依赖；只需四个事实（语句边界、首关键字、顶层 WHERE、禁用项），不需要语法树；对 `SHOW` / `EXPLAIN ANALYZE` / MySQL 提示等非标准写法天然宽容，不会误拒 | 需自己覆盖各方言字面量规则，覆盖不全时有 fail closed 兜底 | **采用** |
| B `sql-parser-cst` | 引真实解析器，遍历 CST 判定 | 结构正确性有保证，注释与字面量天然区分 | 体积数百 KB；对厂商私有语法（`/*!` 版本注释、`SHOW`、`EXPLAIN ANALYZE`、`LOCK IN SHARE MODE`）可能直接报错 → 运维场景误拒代价高 | 备用：A 若在测试矩阵上有 ≥3 条无法通过则切换 |
| C 继续用正则 + 逐条打补丁 | 补字符串感知的预处理 | 改动最小 | 补丁会不断增生，且无法解决"检查 A / 执行 B"的错位 | 否决 |

选 A 的关键理由：守卫只需要"是不是单条、开头是什么、顶层有没有 WHERE、有没有禁用项"。用不到完整的语法树。为四个问题引入一个解析器，属于规范里明令避免的"为一个小功能引入大依赖"。

## 2. 目录影响

| 层 | 文件 | 改动 |
|---|---|---|
| Service（新增） | `main/services/sql-lexer.ts` | tokenize / splitStatements，方言规则 |
| Service（重写） | `main/services/sql-guard.ts` | 基于 token 判定；返回原文切片 |
| Service（重写） | `main/services/sql-write-guard.ts` | 顶层 WHERE 与内容判定 |
| Service（微调） | `main/services/sql-optimize.model.ts` | `stripSqlComments` 调用改为带方言；第 356 行的二次正则在回归中核对 |
| Controller | `query.service.ts`、`dashboard.service.ts` | 调用点传入方言（由连接类型映射） |
| 测试（新增） | `main/services/sql-lexer.test.ts` | 词法与切分矩阵 |
| 测试（扩充） | `sql-guard.test.ts`、`sql-write-guard.test.ts` | 按 spec 的 P/R 用例扩充 |

preload、`shared/api.ts`、渲染层、数据库 schema 无改动。MVC 方向不变：词法器属于 Model 层基础设施之外的纯函数，被 Service 调用，不依赖 IPC 与 React。

## 3. 词法规则

**字符串**

- 单引号 `'...'`，`''` 表示转义后的单引号（三种方言通用）。
- MySQL：反斜杠转义 `\'`、`\\` 生效。
- PostgreSQL：`E'...'` 前缀时反斜杠生效，普通 `'...'` 中反斜杠不转义；`$tag$ ... $tag$` 与 `$$ ... $$` 为字符串，内部不解析。
- SQLite：`''` 转义；无反斜杠转义。

**引号标识符**

- `"x"`（PostgreSQL、SQLite、MySQL ANSI 模式）、`` `x` ``（MySQL）、`[x]`（SQLite 兼容）。
- 引号标识符内的内容**一律不参与关键字匹配**，这是修复 `SET "where" = 1` 绕过的手段。

**注释**

- `--` 到行尾：三种方言通用（MySQL 要求 `--` 后跟空白，保守起见两者都当注释）。
- `#` 到行尾：**仅 MySQL**。PostgreSQL 的 `#` 是异或运算符，SQLite 的 `#` 非法（当作 operator 处理）。
- `/* ... */`：MySQL 与 SQLite 不支持嵌套；PostgreSQL 支持嵌套，需计数。

**语句分隔**

- 仅在 `depth === 0` 且 token 为 `semicolon` 时切分。
- 结尾分号与空白不进入语句 token 列表。

**无法识别**

- 未闭合字符串 / 块注释 / dollar-quote：抛 `无法解析该语句，已拒绝执行`。

## 4. 判定逻辑

`assertReadOnlySql(sql, dialect)`：

1. 切分语句，必须恰好 1 条，否则抛"只允许执行单条语句"。
2. 取第一条语句的首个非注释 token，必须为 `keyword` 且属于 `select | show | explain | desc | describe`，否则抛既有文案。
3. 禁用项扫描（token 序列，忽略字符串与注释）：
   - `into` 后紧跟 `outfile` 或 `dumpfile`
   - `for` 后紧跟 `update`
   - `lock` `in` `share` `mode` 连续
   - 标识符 `sleep` / `benchmark` / `pg_sleep` 紧跟 `(`
4. 返回 `sql.slice(first.start, last.end)`（即原语句，保留注释），去掉结尾分号与首尾空白。

`assertWriteSql(sql, dialect)`：

1. 切分，必须恰好 1 条。
2. 首关键字属于 `insert | update | delete`，kind 取该关键字。
3. `update` / `delete` 必须有 `depth === 0` 的 `where` token，且其后至少还有一个非注释 token，否则抛既有文案。
4. 禁用项同上（保留现有 `INTO OUTFILE` 检查）。
5. 返回原文切片。

`stripSqlComments(sql, dialect)`：词法版，注释替换为一个空格，字符串与标识符原样保留。保持导出名与参数顺序，第三个参数可选。

## 5. 调用点改动

| 位置 | 方言来源 |
|---|---|
| `query.service.ts` 只读/写/分页/导出/影响预估 | 连接记录的 `type`：`mysql`→mysql、`postgres`→postgres、`sqlite`→sqlite |
| `dashboard.service.ts` 卡片校验 | 卡片关联连接的 `type` |
| `sql-optimize.model.ts` | 同上（仅 MySQL / PostgreSQL 有优化能力） |
| `ai/mcp/tools.ts` 的 `ops_*_query` | 沿用 query.service，无需单独改 |

不改 IPC 参数：方言在主进程内部从连接推导，渲染层无感知。

## 6. 测试策略

- 新增 `sql-lexer.test.ts`：每种方言的字面量、注释、嵌套注释、dollar-quote、切分各至少 3 例；未闭合输入各 1 例。
- 扩充守卫测试：spec 的 P1–P9、R1–R15 逐条落地为断言。
- 反向回归：把 spec「背景」表里的 7 条实测失败用例，全部作为回归用例固化——它们的当前结果就是 bug 的证明。
- 运行顺序：先跑新测试（应全部失败），再改实现，最后全量 `npm test` 415 例不退化。

## 7. 风险与应对

| 风险 | 应对 |
|---|---|
| 词法规则写错导致放行 | 每条规则配一条拒绝用例；fail closed 兜底 |
| 返回原文后审计体积变大 | 展示层截断沿用；不在存储层截断 |
| 既有 415 例中依赖"返回剥注释文本"的断言 | 先在 plan 阶段 grep 出所有断言 `statement` 内容的用例，逐条判定是行为变更还是 bug |
| 方言参数遗漏导致 PG 用 MySQL 规则 | 调用点清单逐项核对；`typecheck` 无法发现（可选参数），靠测试补一条"postgres 连接执行 `SELECT a # b`"的集成级用例 |
