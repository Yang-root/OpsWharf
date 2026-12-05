# 032 SQLite 接入评估（P5.1 后续，决策稿）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 状态：评估完成；已决策采用只读接入，实施见 [033 SQLite 只读接入](../033-sqlite-readonly/spec.md)。

## 1. 结论摘要

* 技术上可行，且无需引入原生模块：Electron 45.5.0 自带 Node 24.22.3，`node:sqlite` 可直接使用。
* 建议只做**只读接入**：本地文件型数据库用于离线分析、日志/导出库查看；不做写操作。
* 驱动使用 `node:sqlite` + **worker 线程隔离**。原因为同步 API，直接在主进程执行大查询会阻塞整个应用。
* 驱动层用 `readOnly: true`、`allowExtension: false`、`setAuthorizer` 拒绝写与 ATTACH；SQL 守卫仍作为第一道防线。
* 改动面中等偏大：连接模型、连接表单、查询链路、对象浏览、AI 工具、导入导出都要增加第五种连接类型。
* 若没有明确使用场景，建议暂不接入；若接入，先做只读 MVP，不排写操作与 SQLCipher。

## 2. 环境验证（已执行）

在 `apps/desktop` 使用 Electron 自带 Node 运行时（`ELECTRON_RUN_AS_NODE=1`）验证：

```text
electron=45.5.0
node=24.22.3
modules=150
node:sqlite=available
rows=[{"id":1,"name":"a"}]
readonly=blocked: attempt to write a readonly database
attach=allowed                      # 未设置 authorizer 时
blocked-ok=INSERT -> not authorized # 设置 authorizer 后
blocked-ok=ATTACH -> not authorized
authorizer=function
```

要点：

1. `node:sqlite` 在当前 Electron 版本可用，无需 `electron-rebuild`、无 ABI / asar 原生模块问题。
2. `readOnly: true` 能阻止写入，但**不能阻止 ATTACH**；必须叠加 SQL 守卫或 authorizer。
3. `setAuthorizer`（Node 24.10+）可在驱动层拒绝 `INSERT / UPDATE / DELETE / ATTACH / DDL`，作为第二道防线。
4. `timeout` 只是 busy timeout，不是查询超时；同步查询无法从主线程中断，需 worker 终止。

## 3. 候选驱动对比

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| `node:sqlite`（推荐） | Electron 内置、零依赖、无需重编译；支持 readOnly / authorizer / timeout | 同步 API；API 较新，需锁定 Electron 版本 | 只读场景首选 |
| `better-sqlite3` | 成熟、生态好、性能强 | 原生模块，需按 Electron ABI 重编译；打包需 asar unpack；仍是同步 API | 需要 SQLCipher 或更成熟 API 时再考虑 |
| `sqlite3` | 异步 API、使用广泛 | 原生模块与 Node 24 预编译风险；维护状态需评估 | 不推荐 |
| `sql.js`（WASM） | 无原生依赖 | 整库载入内存，大文件不可行；写入需导出整库 | 不推荐 |

## 4. 推荐接入形态（若决策为“做”）

### 4.1 连接模型

新增第五种连接类型 `sqlite`，不复用 MySQL 的 host/port/username。

* `ConnectionSummary / ConnectionInput / StoredConnection / ConnectionPortable` 增加 `filePath?: string`。
* SQLite 连接规则：
  * `filePath` 必填、绝对路径、存在且为文件；
  * `host / port / username / password` 不参与校验，界面隐藏；
  * `readonly` 强制 `true`；
  * 不写入密钥库；`hasSecret=false`。
* 连接表单：类型瓦片增加 SQLite；选择后显示「数据库文件」+ 文件选择按钮，隐藏主机/端口/用户名/密码。
* 端口/主机字段对 SQLite 置空或使用占位值，导出时同样不携带敏感信息。
* `filePath` 属于本机隐私信息：建议不写入可移植导出文件，导入后要求重新选择。

### 4.2 查询链路

* 新增 `connectors/sqlite.connector.ts`：
  * `runSqliteQuery(filePath, sql, limit)`：只读打开、`PRAGMA query_only` 可选、执行单条 SELECT、归一化 BigInt / Buffer、截断到 500 行。
  * `testSqliteConnection(filePath)`：只读打开并执行 `SELECT 1`。
  * 错误映射：文件不存在、无权限、非数据库文件、WAL 只读打开失败等转为中文提示。
* `query.service.ts`：
  * `runQuery / runQueryPage` 增加 sqlite 分支；`LIMIT n OFFSET m` 对 SQLite 可用，分页逻辑无需重写。
  * `planQuery`：读语句允许；写语句直接拒绝「SQLite 连接仅支持只读查询」，不进入 009 写链路。
  * 写工具、批量查询、写审计不增加 SQLite 分支。
* SQL 守卫沿用 `assertReadOnlySql`：仅 `SELECT / SHOW / EXPLAIN / DESC`，多语句拒绝。
  * 已知限制：`WITH ... SELECT`（CTE）会被拒绝；`PRAGMA` 不允许用户直接执行。
  * 对象浏览使用独立的只读元数据连接执行固定 SQL（`sqlite_master` / `table_info`），不复用用户查询会话。

### 4.3 对象浏览

* `sql-objects.service.ts` 的连接类型扩展为 `mysql | postgres | sqlite`。
* SQLite 没有 schema：
  * 命名空间固定返回一个 `main`（或文件名）；
  * 表/视图来自 `sqlite_master`；
  * 列来自 `PRAGMA table_info` / `table_xinfo`，标记主键与可空。
* 点击表生成 `SELECT * FROM "表名" LIMIT 500`。

### 4.4 AI 与治理

* 新增只读工具 `ops_sqlite_query`（或把现有 SQL 查询工具泛化为 `ops_sql_query`；后者会影响现有工具名与权限，建议先新增）。
* `ops_list_connections` 自动包含 SQLite 连接；scope 仍按 connectionId 校验。
* 不新增 SQLite 写工具；`ops_sql_optimize`、诊断剧本、批量巡检先不支持 SQLite。
* 提示词明确：SQLite 只读，禁止建议写操作或 `ATTACH`。

### 4.5 渲染层与工作区

* `ConnectionDialog`：第五种类型、文件选择、只读标识。
* `ConnectionTree`：SQLite 图标与文件路径展示。
* SQL 工作区、历史、图表、导出、分页复用现有 `QueryResult` 链路，预计无需额外分支。
* 仪表盘收藏的 SQLite 查询可正常刷新（只读）。

### 4.6 打包与运行

* `node:sqlite` 为 Node 内置模块，无需原生模块重编译、无需 asar unpack。
* 但 Electron 升级可能改变 Node 版本与 `node:sqlite` 可用性；升级时需保留启动自检。
* 若改用 `better-sqlite3`，必须补 `@electron/rebuild` 与打包配置；本评估不建议。

## 5. 安全模型

| 层 | 措施 |
|---|---|
| SQL 守卫 | 仅单条 SELECT / EXPLAIN 等；拒绝多语句、DDL、DML、ATTACH |
| 驱动 | `readOnly: true`；`allowExtension: false`；`timeout` 设置 busy timeout |
| Authorizer | 拒绝 INSERT / UPDATE / DELETE / ATTACH / DETACH / CREATE / DROP / ALTER |
| 路径 | 用户通过系统文件选择器选择；绝对路径、存在、是文件；不通过 SQL 拼接路径 |
| 进程 | worker 线程执行，超时后终止 worker，避免阻塞主进程 |
| 数据边界 | 仅能读取所选文件内对象；文件权限由操作系统控制；不支持加密库 |

注意：
* `readOnly` 不能阻止 ATTACH，authorizer 与 SQL 守卫必须同时存在。
* 恶意构造的 SQLite 文件仍可能触发解析器漏洞；只应打开用户信任的文件。
* 不支持 SQLCipher；需要加密库时应单独立项评估 `better-sqlite3` + SQLCipher。

## 6. 主要风险

1. **同步驱动阻塞**：`DatabaseSync` 在主进程执行大表扫描会冻结窗口；必须 worker 化，并处理超时、取消、worker 崩溃。
2. **WAL 只读打开**：WAL 模式数据库在缺少 `-shm/-wal` 或目录不可写时可能无法只读打开；需给出明确提示，禁止静默改为可写。
3. **API 稳定性**：`node:sqlite` 相对新；需锁定 Electron 版本并在启动时自检。
4. **路径隐私/可移植性**：连接导出会泄露本机路径；建议不导出，导入后重选。
5. **守卫方言差异**：CTE、`PRAGMA`、SQLite 特有函数与 MySQL/PG 不一致；MVP 先限制，后续按需扩展。
6. **维护面扩大**：第五种连接类型会影响连接表单、对象浏览、AI 工具、导入导出、测试矩阵；需要确认使用频率。

## 7. 决策选项

| 选项 | 内容 | 建议 |
|---|---|---|
| A 不接入 | 继续用外部 SQLite 工具；本应用不增加维护面 | 无明确场景时采用 |
| B 只读接入（推荐） | `node:sqlite` + worker + 只读 + 对象浏览 + AI 只读工具 | 有真实本地分析需求时采用 |
| C 只读 + 写 | 追加 009 式审批、写守卫、备份/回滚 | 当前不建议；风险与成本最高 |
| D 先做原型 | 仅连接 + 查询 + 对象浏览，不上连接列表/AI | 用于验证需求，但会产生废弃代码 |

**推荐：先确认使用场景；若有至少一个明确场景，按 B 实施只读 MVP。**

## 8. 若选 B 的验收草案

* **SQLT-01** 选择 SQLite 文件创建连接；不存在/无权限/非数据库文件给出可读错误。
* **SQLT-02** 只读查询、分页、导出、图表、历史正常；10 万行以上查询不冻结界面（worker 超时可控）。
* **SQLT-03** 写语句、DDL、多语句、ATTACH、PRAGMA 写入全部拒绝；即使绕过 SQL 守卫，驱动与 authorizer 仍拒绝。
* **SQLT-04** 对象浏览列出表/视图/列与主键，点击可回填 SELECT。
* **SQLT-05** AI `ops_sqlite_query` 只读、scope 内可用；越权连接与写请求被拒绝。
* **SQLT-06** WAL 数据库只读打开失败时提示明确，不自动改为可写。
* **SQLT-07** 连接导出不含本机路径；导入后要求重新选择文件。
* **SQLT-08** 打包后无原生模块依赖，应用可正常启动并查询。

## 9. 待决策

1. 是否存在明确的 SQLite 使用场景（离线日志库、导出库、测试夹具、应用内嵌数据）？
2. 是否接受只读、不支持 CTE/PRAGMA 的 MVP 边界？
3. 是否需要 SQLCipher 加密库？若需要，方案与成本会显著变化。
4. 是否接受新增第五种连接类型带来的维护面？
