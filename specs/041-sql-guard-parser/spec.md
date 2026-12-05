# 041 SQL 守卫语法化

> 状态：待评审　　spec 编号：041　　对应待办：ENG-01
> 关联：[分阶段开发计划](../../docs/待开发功能分阶段开发计划.md)（阶段 0）、[开发规范](../../docs/开发规范.md)

## 背景与目标

只读与写操作的文本层防线目前是正则匹配（`main/services/sql-guard.ts`、`main/services/sql-write-guard.ts`），先调用 `stripSqlComments` 删注释，再用 `^select|^update` 和 `\bwhere\b` 判断。这套实现有两个方向的错误：**放过了不该放的**，以及**改坏了不该改的**。

对当前实现实测（2026-12-05，逐条复现）：

| 输入 | 当前结果 | 应该 |
|---|---|---|
| `UPDATE users SET note='no where here'` | **通过**——字符串里的 `where` 满足了 `\bwhere\b`，实际是无条件全表更新 | 拒绝 |
| `UPDATE t SET "where" = 1` | 通过——带引号的列名同样命中正则 | 拒绝 |
| `SELECT 'a#b' AS tag` | 通过，但函数返回 `SELECT 'a` 交给驱动 → 语法错误 | 原样执行 |
| `SELECT '/*' AS x` | 返回 `SELECT '` → 语法错误 | 原样执行 |
| PostgreSQL `SELECT a # b FROM t` | `#` 被当注释，截断成 `SELECT a` | 原样执行 |
| `SELECT 'a;b' AS x` | 被拒绝为"多语句" | 允许 |
| `SELECT /*+ MAX_EXECUTION_TIME(1000) */ id FROM t` | 优化器提示被静默删除 | 保留 |

根因是同一个：**注释剥离与关键字判断都作用在字符层面，不区分字符串、标识符、注释和真正的语句结构**；而且 `assertReadOnlySql` 返回的是剥离后的文本，导致"检查的 SQL"与"执行的 SQL"不是同一句。

目标：把四个判断（语句边界、语句类型、顶层 WHERE、禁用项）改为词法级；并保证**执行的语句就是用户写的语句**，守卫不再改写 SQL 内容，只在边界处 trim 与去掉结尾分号。

## 范围

**做**

- 新增词法器：字符串、引号标识符、行注释、块注释、dollar-quote、语句分隔符，按方言区分。
- 语句切分：分号只在词法层面生效，字符串与注释里的分号不算。
- 语句类型判定、顶层 WHERE 判定、禁用项判定，全部改为 token 级。
- 为守卫函数增加方言参数，调用点按连接类型传入。
- `stripSqlComments` 改为词法版本（保留字符串内容），供 `sql-optimize.model.ts` 继续使用。
- 测试矩阵：覆盖三种方言的正向用例与拒绝用例。

**不做**

- 不做语义校验（列存在性、权限判定），数据库账号权限仍是兜底。
- 不放开 `WITH`。PostgreSQL 允许 `WITH x AS (DELETE ...) SELECT`，放开会引入数据修改 CTE，本 spec 维持拒绝。
- 不实现多语句执行；`018` 的分段执行保持在渲染层。
- 不合并 `renderer/src/lib/sql-split.ts`。分层规则禁止渲染层 import 主进程代码，本 spec 只要求两处行为**语义一致**，不共用实现。
- 不改 SQLite 的 authorizer 兜底，不改任何执行路径与 IPC 通道。

## 用户故事

1. 作为使用者，我在只读连接里执行 `SELECT '#' AS tag`，应该原样执行，而不是收到莫名其妙的语法错误。
2. 作为 DBA，我在写连接里执行 `UPDATE t SET note='where'`，应该被明确拒绝，而不是静默变成全表更新。
3. 作为审计者，我在审计与历史里看到的 SQL，必须与实际发给数据库的完全一致。
4. 作为使用者，我写的优化器提示（`/*+ ... */`）不应被工具悄悄删掉。

## 界面与交互

无新增界面，无交互变更。约束：

- 错误文案保持中文、说明原因、不暴露 token 细节。
- 以下既有文案被 UI 与测试引用，**必须原样保留**：`SQL 不能为空`、`只允许执行单条语句`、`只允许执行 SELECT / SHOW / EXPLAIN / DESC 语句`、`必须包含 WHERE 条件，已拒绝全表变更`、`禁止使用 INTO OUTFILE / DUMPFILE`、`禁止使用 FOR UPDATE`、`禁止使用 LOCK IN SHARE MODE`、`禁止使用 SLEEP`、`禁止使用 BENCHMARK`、`写操作仅允许 INSERT / UPDATE / DELETE；DDL 与其它语句一律拒绝`。

## 接口契约

新增模块 `main/services/sql-lexer.ts`：

```ts
export type SqlDialect = 'mysql' | 'postgres' | 'sqlite'

export type SqlTokenKind =
  | 'keyword'        // 未加引号的词，值与关键字表比较
  | 'identifier'     // 未加引号的普通标识符
  | 'quoted-identifier' // "x" `x` [x]
  | 'string'         // 'x'、E'x'、$tag$x$tag$
  | 'number'
  | 'operator'
  | 'punctuation'    // ( ) , . 等，用于计算括号深度
  | 'comment'
  | 'semicolon'
  | 'whitespace'

export interface SqlToken {
  kind: SqlTokenKind
  text: string
  /** 在原始 SQL 中的起止下标，用于原样切片返回 */
  start: number
  end: number
  /** 括号深度，语句开头为 0 */
  depth: number
}

export function tokenizeSql(sql: string, dialect: SqlDialect): SqlToken[]
/** 按顶层分号切分，返回每条语句的 token（已排除分号与首尾空白） */
export function splitStatements(sql: string, dialect: SqlDialect): SqlToken[][]
```

修改既有导出（保持向后兼容，新增参数可选）：

```ts
// sql-guard.ts
export function assertReadOnlySql(sql: string, dialect?: SqlDialect): string
export function stripSqlComments(sql: string, dialect?: SqlDialect): string

// sql-write-guard.ts
export function assertWriteSql(sql: string, dialect?: SqlDialect): ParsedWriteSql
export function isWriteSql(sql: string, dialect?: SqlDialect): boolean
```

- `dialect` 缺省 `'mysql'`：现有调用点即使不改也不会退化到更宽松的行为。
- `assertReadOnlySql` 与 `assertWriteSql` 的返回值改为**原始语句切片**（保留注释与字符串内容），仅去掉结尾分号与首尾空白。这是本 spec 的行为变更，需在实现中同步核对审计与历史记录。
- IPC 通道、preload 契约、`shared/api.ts` 均不变。

## 数据模型

无变更。审计与查询历史仍记录用户原始输入。

## 权限与安全

- 本 spec 是只读/写操作在应用层的第一道防线，数据库账号权限是第二道。所有改动只允许**收紧**，任何现有拒绝项不得删除或放宽。
- 禁用项从字符匹配改为 token 级匹配：`INTO OUTFILE` / `INTO DUMPFILE`、`FOR UPDATE`、`LOCK IN SHARE MODE`、`SLEEP(`、`BENCHMARK(`，并新增 PostgreSQL 的 `pg_sleep(`。
- **Fail closed**：词法器遇到未闭合的字符串、未闭合的块注释、不认识的引号字符时，直接抛出"无法解析该语句，已拒绝执行"，不允许猜测后放行。
- 写操作判定强化：`UPDATE`/`DELETE` 必须有**括号深度为 0** 的 WHERE，且 WHERE 之后必须还有内容。`UPDATE t SET a=(SELECT 1 WHERE 1=1)` 属于外层无 WHERE，必须拒绝。
- 守卫不再改写 SQL 内容，消除"检查 A、执行 B"的错位；审计记录与执行内容一致。

## 验收标准

**正向（必须通过）**

| 编号 | 输入 | 预期 |
|---|---|---|
| P1 | `SELECT '#tag' AS t` | 通过，返回原样文本 |
| P2 | `SELECT 'a;b' AS x` | 通过（单语句） |
| P3 | `SELECT '/*' AS x` / `SELECT '--' AS x` | 通过，不被截断 |
| P4 | PostgreSQL `SELECT a # b FROM t` | 通过，`#` 不作注释 |
| P5 | `SELECT /*+ MAX_EXECUTION_TIME(1000) */ id FROM t` | 通过，提示保留 |
| P6 | `UPDATE users SET a=1 WHERE id=$1 RETURNING id`（postgres） | 通过，kind=update |
| P7 | `INSERT INTO t VALUES ('a;b')` | 通过，字符串内分号不切分 |
| P8 | `DELETE FROM t USING o WHERE t.id=o.id`（postgres） | 通过 |
| P9 | 结尾分号与首尾空白 | 通过，返回文本已 trim 且无结尾分号 |

**拒绝（必须通过，且原因可读）**

| 编号 | 输入 | 预期 |
|---|---|---|
| R1 | `UPDATE users SET note='no where here'` | 拒绝：必须包含 WHERE |
| R2 | `UPDATE t SET "where" = 1` | 拒绝：必须包含 WHERE |
| R3 | `DELETE FROM users /* where */` | 拒绝：必须包含 WHERE |
| R4 | `UPDATE t SET a=(SELECT 1 WHERE 1=1)` | 拒绝：WHERE 在括号内 |
| R5 | `UPDATE t SET a=1 WHERE` | 拒绝：WHERE 后无内容 |
| R6 | `SELECT 1; DROP TABLE x` | 拒绝：只允许单条语句 |
| R7 | `/* SELECT */ DELETE FROM users WHERE id=1` | 通过（注释前缀）——注意此项归正向，见下方说明 |
| R8 | `DELETE FROM users WHERE id=1 INTO OUTFILE '/tmp/x'` | 拒绝：INTO OUTFILE |
| R9 | `SELECT pg_sleep(10)`（postgres） | 拒绝：pg_sleep |
| R10 | `SELECT * FROM t FOR UPDATE` | 拒绝：FOR UPDATE |
| R11 | `SELECT * FROM t LOCK IN SHARE MODE` | 拒绝 |
| R12 | PG `DO $$ BEGIN DELETE FROM users; END $$` | 拒绝（dollar-quote 内的分号不得导致切分错误） |
| R13 | `WITH x AS (DELETE FROM users RETURNING *) SELECT * FROM x` | 仍拒绝 |
| R14 | `SELECT 'unterminated` | 拒绝：无法解析（fail closed） |
| R15 | 空串 / 纯空白 / 纯注释 | 拒绝：SQL 不能为空 |

> R7 是既有用例的回归点：注释前缀后跟 DELETE 必须仍判定为 delete 并通过 WHERE 检查。它不是拒绝项，放在此处是为了提醒实现者不要因词法改造而漏掉注释前缀的处理。

**回归**

- 现有 `sql-guard.test.ts`（6 例）与 `sql-write-guard.test.ts`（7 例）全部通过，断言内容不改（除非规范要求的行为变更，需在 test-report 里逐条说明）。
- `npm run typecheck`、`npm run build`、`npm test`（415 例）全绿。
- `sql-optimize` 的 DDL 建议相关用例不退化。

## 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 词法覆盖不全（MySQL `/*!...*/`、PG `E''` 与 `U&''`、SQLite `[...]`） | 误拒合法语句 | 逐项写进测试矩阵；未覆盖语法一律 fail closed 并在 spec 追加 |
| 返回原始文本后，审计记录变大且含注释 | 历史列表显示冗长 | 展示层截断仍保留（现有行为）；审计存原文，不做改写 |
| `stripSqlComments` 语义变化影响 `sql-optimize.model.ts:356` | 索引建议文本不一致 | 该项单独跑回归；必要时改为调用词法版并在 test-report 说明 |

**待定（需评审确认）**

1. 优化器提示 `/*+ ... */`：保留原样（本 spec 默认）还是拒绝？保留的理由是它不影响语句类型；拒绝的理由是少见且可能被滥用。建议保留。
2. `WITH ... SELECT`（不含数据修改）是否放开？本 spec 维持拒绝，若放开需单独立项并处理 CTE 内 DML 递归检查。
