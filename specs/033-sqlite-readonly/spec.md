# 033 SQLite 只读接入（P5.1 后续）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 决策依据：[032 SQLite 接入评估](../032-sqlite-evaluation/spec.md)
> 依赖：015 PostgreSQL 只读接入、017 对象浏览器、P5.2 结果集交互。
> 状态：已实现，待人工验收。

## 1. 目标

以第五种连接类型接入本地 SQLite 文件，仅提供只读查询与对象浏览：

1. 连接管理支持 `sqlite` 类型：文件选择、路径校验、只读标识、连接测试。
2. SQL 工作区支持 SQLite 的 SELECT / EXPLAIN、分页、导出、图表、历史与 AI 只读查询。
3. 对象浏览器列出表 / 视图 / 列与主键。
4. 驱动使用 Electron 内置 `node:sqlite`，不引入原生模块；查询在 worker 线程执行，带超时终止。
5. 驱动层 `readOnly + allowExtension=false + setAuthorizer` 与 SQL 守卫共同保证只读。

### 不做

* 不做 SQLite 写操作、DDL、ATTACH / DETACH、用户级 PRAGMA。
* 不支持 CTE（`WITH ... SELECT`）、SQLCipher 加密库、WAL 写回、数据库修复。
* 不把 SQLite 纳入批量查询、定时任务、告警、诊断剧本、SQL 优化与巡检。
* 不新增原生依赖；不打包、不发布、不提交 Git。

## 2. 契约

```ts
export type ConnectionType = 'mysql' | 'postgres' | 'redis' | 'ssh' | 'sqlite'

export interface ConnectionSummary {
  // 现有字段...
  /** SQLite 数据库文件绝对路径；其他类型为空 */
  filePath: string
}

export interface ConnectionInput {
  // 现有字段...
  filePath?: string
}
```

* `StoredConnection` / `ConnectionPortable` 同步增加 `filePath?: string`。
* `DesktopApi.connections` 新增 `pickSqliteFile: () => Promise<string | null>`。
* 其他查询 IPC 契约不变，复用 `QueryResult / QueryPageInput`。

## 3. 主进程

### 3.1 worker

* 新增 `main/connectors/sqlite.worker.ts`，通过 electron-vite `?nodeWorker` 加载。
* 请求类型：
  * `query`：`{ filePath, sql, limit }` → `{ columns, rows, rowCount, truncated, durationMs }`
  * `test`：`{ filePath }`
  * `namespaces`：固定返回 `[{ name: 'main', kind: 'database', isCurrent: true }]`
  * `tables`：`{ filePath }` → `sqlite_master` 中 table / view
  * `columns`：`{ filePath, table }` → `pragma_table_info(?)`
* 每个请求创建独立 worker；主进程 15 秒超时后 `terminate()` 并返回「查询超时」。
* 查询使用 `prepare(sql).setReturnArrays(true).iterate()`，最多读取 `limit + 1` 行后停止；数值归一化 BigInt / Uint8Array / null。
* 用户查询连接：`readOnly: true`、`allowExtension: false`、`timeout: 2000`，authorizer 仅允许 `SQLITE_SELECT / SQLITE_READ / SQLITE_FUNCTION / SQLITE_RECURSIVE`，其余拒绝。
* 元数据连接：同样只读，但不设置 authorizer，仅执行固定 SQL。

### 3.2 连接器

* 新增 `sqlite.connector.ts`：worker 调用封装、错误中文化（文件不存在、无权限、非数据库、只读/WAL 打开失败、超时）。
* 导出 `runSqliteQuery`、`testSqliteConnection`、`listSqliteNamespaces / Tables / Columns`。

### 3.3 连接服务

* `validate`：`sqlite` 要求 `filePath` 非空、绝对路径、存在且为文件；忽略 host/port/username/password；`readonly` 强制 `true`。
* `saveConnection`：SQLite 不写入密钥。
* `testConnection`：SQLite 分支调用 `testSqliteConnection`。
* 新增 `pickSqliteFile()`：`dialog.showOpenDialog`，过滤器 `.db/.sqlite/.sqlite3`（允许所有文件），返回绝对路径。
* `connection-io`：导出/导入携带 `filePath`（显式配置迁移；路径会写入导出文件，需在文档说明）。

### 3.4 查询服务

* `runQuery / runQueryPage` 增加 sqlite 分支；分页使用现有 `LIMIT n OFFSET m`。
* `planQuery`：SQLite 读语句允许；写语句返回「SQLite 连接仅支持只读查询」，不进入写链路。
* `runWriteQuery`、`executeMysql/PostgresWrite`、`runBatchQuery` 不接受 SQLite。
* `sql-objects.service`：连接类型扩展为 `mysql | postgres | sqlite`，SQLite 使用单命名空间 `main`，表/列走连接器元数据。

## 4. 渲染层

* 连接表单：类型瓦片增加 SQLite；选择后显示「数据库文件」输入框 + 选择按钮，隐藏主机 / 端口 / 用户名 / 密码；只读复选框固定勾选并禁用。
* 连接树：SQLite 图标、标签、路径摘要；点击打开 SQL 工作区。
* SQL 工作区：`dialect` 增加 `sqlite`，标题显示 SQLite；格式化使用 sql-formatter 的 `sqlite` 语言；只读提示沿用现有逻辑。
* 命令面板 / 工作区空状态 / 连接文案补充 SQLite。
* 诊断、告警、巡检、定时任务、SQL 优化继续只列 MySQL / PostgreSQL（或显式排除 SQLite）。

## 5. AI

* 新增只读工具 `ops_sqlite_query`（复用 SQL 查询摘要与工作区推送），描述明确禁止写、ATTACH、PRAGMA。
* `ops_list_connections` 自动包含 SQLite；scope 仍按 connectionId 校验。
* 不新增 SQLite 写工具；`ops_sql_optimize`、`ops_diagnose` 对 SQLite 明确拒绝。

## 6. 安全

1. SQL 守卫：单条 SELECT / EXPLAIN；拒绝多语句、DML、DDL、ATTACH。
2. 驱动：只读打开 + 禁用扩展 + authorizer 白名单；即使绕过守卫也无法写或附加数据库。
3. 路径：仅系统文件选择器返回的绝对路径；保存时再次校验存在与文件类型。
4. 进程：worker 超时终止；worker 崩溃只影响当前查询，不崩溃主进程。
5. 不执行用户提供的 PRAGMA；元数据 SQL 固定且参数化。
6. WAL 只读打开失败时返回明确错误，不静默切换可写。

## 7. 验收

* **SQLT-01** 选择 SQLite 文件创建连接；不存在 / 无权限 / 非数据库文件错误可读。
* **SQLT-02** SELECT、分页、导出、图表、历史正常；大查询超时可终止且界面不冻结。
* **SQLT-03** 写语句、DDL、多语句、ATTACH、PRAGMA 全部拒绝；authorizer 兜底生效。
* **SQLT-04** 对象浏览列出表 / 视图 / 列 / 主键，点击回填 SELECT。
* **SQLT-05** AI `ops_sqlite_query` 只读、scope 内可用；越权与写请求拒绝。
* **SQLT-06** WAL 数据库只读打开失败提示明确，不自动改为可写。
* **SQLT-07** 连接导出包含文件路径并有说明；导入后可正常测试（文件需存在）。
* **SQLT-08** 打包构建无原生模块依赖；应用启动与查询正常。
