# 003 SQL 工作区

## 背景与目标

P1 第二阶段。基于 002 的连接，打通「写 SQL → 只读校验 → 执行 → 结果表格 → 导出」的闭环。

## 范围

**做**

- 点击 MySQL 连接打开 SQL 工作区 Tab，支持多 Tab 与关闭
- CodeMirror 6 编辑器，SQL 语法高亮，Ctrl/Cmd + Enter 执行
- 结果表格：列名、行数、耗时、截断提示
- 只读语句校验（SELECT / SHOW / EXPLAIN / DESC）
- 最近 20 条查询历史，可回填
- 结果导出 CSV（主进程保存对话框，带 BOM）

**不做**

- 表结构树、自动补全、表数据页（后续）
- 写语句、事务、多结果集
- 查询历史持久化（P4 迁移 SQLite 时落地）
- 结果虚拟滚动（P1 行数上限 500，暂不需要）

## 接口契约

| 通道 | 参数 | 返回 |
|---|---|---|
| `query:run` | `{ connectionId, sql }` | `QueryResult` |
| `query:exportCsv` | `{ defaultName, columns, rows }` | `{ saved, path? }` |

```ts
interface QueryResult {
  columns: string[]
  rows: (string | number | boolean | null)[][]
  rowCount: number
  durationMs: number
  truncated: boolean
}
```

## 只读校验规则

1. 去除块注释 `/* */`、行注释 `--` 与 `#` 后取首关键字。
2. 仅允许 `SELECT`、`SHOW`、`EXPLAIN`、`DESC`、`DESCRIBE`；`WITH` 一并拒绝（MySQL 允许 CTE 后接写语句）。
3. 只允许单条语句：去掉结尾分号后不得再出现 `;`。
4. 拒绝 `INTO OUTFILE`、`INTO DUMPFILE`、`FOR UPDATE`、`SLEEP(`、`BENCHMARK(`。
5. 结果最多返回 500 行，超出标记 `truncated`。
6. 查询超时 15s，connectTimeout 10s。

## 数据模型

工作区状态只在渲染进程内存中：

```ts
interface SqlTab {
  id: string
  connectionId: string
  title: string
  sql: string
  result: QueryResult | null
  error: string | null
  running: boolean
}
```

## 权限与安全

- 即使连接关闭了只读开关，P1 仍强制只读校验。
- 密码只在主进程解密，查询入参不含凭据。
- 错误信息不透出堆栈，仅返回驱动 `sqlMessage` 或中文映射。
- CSV 由主进程写盘，渲染进程不直接访问文件系统。

## 验收标准

- [ ] 点击 MySQL 连接打开 Tab，重复点击复用同一 Tab
- [ ] 执行 SELECT 显示列名、行数、耗时
- [ ] UPDATE/INSERT/DELETE/DROP/ALTER 被拒绝
- [ ] 多语句、注释绕过、`INTO OUTFILE`、`SLEEP()` 被拒绝
- [ ] 语法错误返回可读信息，界面不崩
- [ ] 超过 500 行截断并提示
- [ ] 历史记录可回填，最多 20 条
- [ ] 导出 CSV 中文不乱码
- [ ] `npm run typecheck`、`npm run build` 通过

## 风险

- 大结果集在驱动层仍会完整缓冲，10 万行时内存可接受但不理想；后续改流式 + 服务端 limit。
