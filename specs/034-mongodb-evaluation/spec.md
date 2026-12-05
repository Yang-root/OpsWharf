# 034 MongoDB 接入评估（P5.1 后续）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 前置：[033 SQLite 只读接入](../033-sqlite-readonly/spec.md)
> 状态：评估完成，待决策；本文不包含实现。

## 1. 结论摘要

1. **技术可行**：官方 `mongodb` Node 驱动为纯 JS 依赖，无原生模块；当前版本 7.9.1 要求 Node ≥ 20.19，Electron 45 内置 Node 24 满足；驱动支持 MongoDB 4.4+ 服务端。
2. **不能复用 SQL 链路**：MongoDB 是文档模型，没有 SQL 方言、表结构与 `EXPLAIN` 语义，现有 SQL 守卫、SQL 工作区、对象浏览器均不能直接套用，需要新增独立的 Mongo 工作区。
3. **推荐只读结构化查询**：仅提供 `find / aggregate / count / distinct` 四类操作与数据库 / 集合 / 索引浏览；不提供 shell、`db.command`、`eval`、`mapReduce` 与任何写操作。
4. **推荐连接串模型**：连接串（`mongodb://` / `mongodb+srv://`，**不含密码**）+ 密码单独加密存储，可覆盖 Atlas、TLS、副本集等常见部署。
5. **主要风险**：聚合管道成本无法完全约束、新工作区开发面较大、文档 schema-less 导致表格视图列不固定、`listDatabases` 权限差异。

## 2. 环境验证（已执行）

| 项目 | 结果 |
| --- | --- |
| 驱动版本 | `mongodb@7.9.1`（最新版） |
| Node 要求 | `>=20.19.0`；本机 Node 24.21，Electron 45 内置 Node 24.22，均满足 |
| 服务端支持 | 驱动 README 标明支持 MongoDB **4.4+** |
| 运行时依赖 | 仅 `@mongodb-js/saslprep`、`bson`、`mongodb-connection-string-url` 三个纯 JS 包 |
| 安装体积 | 临时目录完整安装 12 个包、559 个文件、约 **6.6 MB**（驱动本体 3.4 MB） |
| 原生模块 | 安装结果中 `.node` 文件数为 **0** |
| 可选 peer 依赖 | `kerberos / snappy / @mongodb-js/zstd / mongodb-client-encryption / socks / AWS / GCP` 全部标记 optional，默认不安装 |
| 驱动冒烟 | `new MongoClient('mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 500 })` 可正常加载，无服务时 517ms 抛出 `MongoServerSelectionError: connect ECONNREFUSED`，证明驱动在当前 Node 下可运行且超时生效 |
| BSON 序列化 | `EJSON` 对 `ObjectId / Long / Decimal128 / Binary / Date` 的 canonical 输出正常 |
| 未验证 | 本机无 MongoDB 实例，真实查询、权限、聚合与游标行为需在验收阶段用 4.4+ 实例补测 |

结论：**不需要原生模块、不需要 rebuild、不影响 Electron 打包链路**；Electron 主进程直接使用官方驱动即可。

## 3. 候选方案

| 方案 | 优点 | 问题 | 结论 |
| --- | --- | --- | --- |
| 官方 `mongodb` 驱动 | 官方维护、纯 JS、支持 SRV/TLS/副本集、类型完整 | 新增约 6.6 MB 依赖；需自行设计只读边界 | **推荐** |
| `mongoose` | ODM、Schema 校验 | 引入额外抽象与体积；运维工具不应假设 schema | 不采用 |
| 子进程调用 `mongosh` | 能力最全 | 任意 JS 执行、外部二进制依赖、无法做结构化只读守卫 | 拒绝 |
| `mongodb-memory-server` | 便于测试 | 运行时下载服务端二进制，只适合测试 | 仅测试可选 |
| 不接入 | 零成本 | 用户需切到 Compass / mongosh | 备选（选项 A） |

## 4. 推荐接入形态（若决策接入）

### 4.1 连接模型

* `ConnectionType` 增加 `mongodb`（第六种类型）。
* 新增字段 `mongoUri: string`：完整连接串，**禁止包含密码**；保存时解析校验：
  * 协议仅允许 `mongodb://` / `mongodb+srv://`；
  * 若 URL 中存在密码，拒绝并提示「请把密码填写在密码框，连接串中不要包含密码」；
  * 从连接串解析 `host / port / database` 仅用于连接树展示与搜索，不参与连接。
* 密码沿用现有密钥库（`${id}:password`），不写入 `connections.json`；`readonly` 强制 `true`。
* `testConnection`：`new MongoClient(uri, { serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000 })` + `db.command({ ping: 1 })`；错误中文化：
  * `AuthenticationFailed`（code 18）/ `code 13` → 用户名或密码错误；
  * `MongoServerSelectionError` → 无法连接（含 DNS、副本集、TLS 可能原因）；
  * TLS / 证书错误单独提示。
* 导入导出携带去密码后的连接串；文档注明连接串可能包含内网主机名。
* MVP **不支持** X.509 客户端证书、OIDC / AWS IAM 等非密码认证。

### 4.2 查询链路

新增 IPC 命名空间 `mongodb.*`，只暴露结构化操作，不暴露任意命令：

| 操作 | 驱动调用 | 主要参数 |
| --- | --- | --- |
| `databases` | `admin().listDatabases()` | 无；权限不足时回退为连接串中的库 |
| `collections` | `db.listCollections({}, { nameOnly: true })` | database |
| `indexes` | `collection.indexes()` | database, collection |
| `find` | `collection.find(filter, { projection, sort, skip, limit, maxTimeMS })` | filter / projection / sort / limit / skip |
| `aggregate` | `collection.aggregate(pipeline, { maxTimeMS, allowDiskUse })` | pipeline |
| `count` | `collection.countDocuments(filter, { maxTimeMS })` | filter |
| `distinct` | `collection.distinct(field, filter, { maxTimeMS })` | field, filter |

* 默认 `limit = 200`，上限 `2000`；同时按字节截断（单次结果 ≤ 5 MB）。
* 服务端 `maxTimeMS = 15000`；客户端 `socketTimeoutMS = 20000`（驱动 7 已废弃客户端级 `timeoutMS`）。
* 游标必须在 `finally` 中 `close()`；超时 / 取消通过 `AbortSignal` 或关闭游标回收。
* 驱动为异步网络 I/O，**不需要 worker 线程**；超时与游标关闭足以避免主进程卡死。
* 结果统一转成可序列化结构：表格视图取顶层字段并集（上限 50 列），嵌套值转 JSON 字符串；JSON 视图使用 `EJSON` canonical 输出。

### 4.3 只读守卫

两道边界：**只暴露读方法**（结构上无法写）+ **参数递归校验**（拒绝服务端 JS 与写入型管道）。

拒绝规则：

1. `filter / projection / sort / pipeline` 任意层级出现键 `$where`、`$function`、`$accumulator` → 拒绝（服务端 JS）。
2. 聚合管道出现 `$out`、`$merge` → 拒绝（写入其他集合）。
3. 管道阶段数上限 30；JSON 文本 ≤ 256 KB、嵌套深度 ≤ 20（防止病态解析）。
4. 不提供 `db.command`、`eval`、`mapReduce`、`$currentOp`、`collMod`、`createIndex` 等入口。
5. `json` 解析失败给出明确错误，不把原始字符串拼进命令。

说明：

* `$expr`、`$lookup`、`$graphLookup`、`$unionWith`、`$sample` 属于只读但可能昂贵，允许使用，由 `maxTimeMS` 与结果上限兜底。
* 应用层只能保证「不发出写命令」；建议同时使用服务端 `read` 角色账号，形成纵深防御。
* 不使用字符串拼接构造命令；结构化对象直接交给驱动。

### 4.4 对象浏览

* 数据库：`listDatabases`；无权限时只显示连接串中的默认库并提示。
* 集合 / 视图：`listCollections`，区分 `collection` 与 `view`。
* 索引：`indexes()` 展示名称、字段、唯一性。
* 点击集合 → 打开 Mongo 工作区并预填 `find`；不自动拉取全量数据。

### 4.5 工作区与结果

* 新增标签类型 `mongo`：`MongoWorkspace`，包含连接信息、数据库 / 集合选择、操作页签（find / aggregate / count / distinct）、JSON 编辑器、结果表格 + JSON 视图、历史、导出。
* 编辑器可使用纯文本 JSON 编辑（不新增 CodeMirror JSON 语言包）或后续再增强。
* 结果表格：列取顶层字段并集（`_id` 优先），嵌套对象 / 数组以 JSON 字符串展示；JSON 视图为主视图，避免 schema-less 误导。
* 导出：JSON（EJSON 数组）默认；CSV 仅导出顶层标量字段。
* 连接树、命令面板、工作区空状态增加 MongoDB；`readonly` 标识沿用。
* 标签持久化：扩展 `PersistedTab` 判别联合或暂不持久化 Mongo 标签（需在实施前定）。

### 4.6 AI 与治理

* 新增只读工具：`ops_mongodb_find`、`ops_mongodb_aggregate`；参数为连接 id、库、集合、过滤 / 管道；结果推送到工作区，仅返回摘要。
* `ops_list_connections` 自动包含 MongoDB。
* 不新增写工具；`ops_diagnose`、巡检、定时任务、告警、SQL 优化不纳入 MongoDB。
* scope、审计、审批沿用现有治理；Mongo 工具无需审批（只读）。

### 4.7 不纳入本期

* 写操作、DDL、索引管理、用户与角色管理、`db.command` 任意命令。
* shell / JavaScript 执行、`mapReduce`、change stream、事务、GridFS、备份恢复。
* 慢查询分析、profiling、`explain` 可视化（可作为后续增量）。
* 巡检、定时任务、告警、诊断剧本、SQL 优化、仪表盘与趋势。
* `mongodb+srv` 之外的 SRV 自定义 DNS、X.509 / LDAP / Kerberos / AWS IAM 认证。

### 4.8 打包与运行

* `mongodb` 加入 `dependencies`，由 electron-vite `externalizeDepsPlugin` 外置，asar 内随 `node_modules` 打包。
* 无 `.node` 文件，无需 electron-rebuild；可选 peer 依赖保持不安装。
* 体积增加约 6.6 MB（解压后），对桌面应用可接受。
* 仅主进程持有连接与驱动，渲染层只经 IPC 获取结果。

## 5. 安全模型

| 威胁 | 缓解 |
| --- | --- |
| 写操作 / 删库 | 只暴露读方法；服务端建议 `read` 角色；无 `db.command` / shell |
| 服务端 JS 执行 | 递归拒绝 `$where / $function / $accumulator`；不提供 `eval` / `mapReduce` |
| 聚合写入 | 拒绝 `$out / $merge` |
| 资源耗尽 | `maxTimeMS 15s`、`limit ≤ 2000`、结果 ≤ 5 MB、游标强制关闭 |
| 主进程阻塞 | 驱动异步 + 超时 + 取消；不使用 worker |
| 凭据泄漏 | 密码仅密文；连接串禁止内嵌密码；导出不含密码；不打印连接串 |
| 越权访问 | 连接级 scope 校验；数据库 / 集合权限由服务端账号决定 |
| 注入 | 不拼接命令字符串；结构化 JSON 直传驱动；参数化校验 |
| TLS 降级 | 由连接串显式控制；未启用 TLS 时在测试结果中提示 |

## 6. 主要风险

1. **新工作区成本**：Mongo 无法复用 SQL 工作区、SQL 守卫与对象浏览器，需独立实现，开发面接近 Redis + SQL 两层。
2. **聚合成本不可完全约束**：`$lookup / $graphLookup / $unionWith` 可放大扫描，`maxTimeMS` 只能止损，不能预估。
3. **连接模型不一致**：URI 模式与现有 host/port 字段不同，需要单独的表单、校验与导入导出逻辑。
4. **schema-less 展示**：文档字段不固定，表格列取并集可能稀疏；需以 JSON 视图为主。
5. **权限差异**：`listDatabases` 需要集群级权限，普通 `read` 账号可能失败，需要降级路径。
6. **BSON 类型**：ObjectId / Long / Decimal128 / Binary / Date 必须统一归一化，否则 IPC 序列化失败。
7. **驱动升级节奏**：主版本 7.x 要求 Node ≥ 20.19，后续升级需跟随 Electron Node 版本。
8. **第六种类型维护面**：连接表单、导入导出、命令面板、AI 工具、测试矩阵都需增加分支。
9. **验证缺口**：当前无真实 Mongo 实例，权限、TLS、副本集行为需在验收阶段补测。

## 7. 决策选项

| 选项 | 内容 | 风险 | 建议 |
| --- | --- | --- | --- |
| A 不接入 | 继续使用 Compass / mongosh | 无 | 可接受 |
| B 只读结构化查询 | find + aggregate + count + distinct + 对象浏览 + AI 只读工具 | 中 | **推荐** |
| C 只读最小版 | 仅 find + 对象浏览，不支持 aggregate | 低 | 价值有限 |
| D 只读 + shell 子集 | 允许受限 `db.command` / JS | 高 | 不推荐 |
| E 只读 + 写 | 增加写操作与审批 | 很高 | 不推荐 |

## 8. 若选 B 的验收草案

* **MDB-01** 使用 `mongodb://` 与 `mongodb+srv://` 连接串创建连接；密码错误、超时、TLS 错误提示可读。
* **MDB-02** 浏览数据库 / 集合 / 视图 / 索引；权限不足时降级为默认库。
* **MDB-03** `find` 支持 filter / projection / sort / skip / limit；表格与 JSON 视图正常；结果超限截断有提示。
* **MDB-04** `aggregate` 正常执行；`$out` / `$merge` / `$function` / `$accumulator` 被拒绝；`$where` 在 filter 中被拒绝。
* **MDB-05** `count` / `distinct` 正常；慢查询在 15 秒内终止，界面不冻结，游标释放。
* **MDB-06** 应用不存在任何写入口；使用可写账号也无法从本应用执行写操作。
* **MDB-07** 结果可导出 JSON（EJSON）与 CSV；历史记录可回放。
* **MDB-08** AI `ops_mongodb_find` / `ops_mongodb_aggregate` 只读、scope 内可用，越权与写请求被拒绝。
* **MDB-09** 打包无原生模块，应用启动、查询与退出正常。

## 9. 待决策

1. 是否接入 MongoDB：A / B / C？
2. 若接入，是否本期包含 `aggregate`（推荐包含）？
3. 是否接受「连接串不含密码 + 密码单独存储」的连接模型？
4. Mongo 标签是否需要持久化（重启恢复）？
5. 目标服务端版本与部署形态（4.4+ / 副本集 / Atlas）？
6. AI 工具范围：仅 find，还是 find + aggregate？
