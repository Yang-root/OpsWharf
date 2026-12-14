# 035 MongoDB 只读接入（P5.1 后续）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 决策依据：[034 MongoDB 接入评估](../034-mongodb-evaluation/spec.md)（选择方案 B：只读结构化查询）
> 状态：已通过（2026-12-11 D2 真机验收，记录见 [014 test-report](../014-p5-roadmap/test-report.md)）。

## 1. 目标

以第六种连接类型接入 MongoDB，仅提供只读结构化查询与对象浏览：

1. 连接管理支持 `mongodb` 类型：连接串（不含密码）、密码加密存储、连接测试、导入导出。
2. 新增独立 Mongo 工作区：`find / aggregate / count / distinct`、数据库 / 集合 / 索引浏览、结果表格与 JSON 视图、历史与导出。
3. 所有查询经结构化参数直传官方驱动，不提供 shell、`db.command`、`eval`、`mapReduce` 或任何写入口。
4. 参数递归守卫拒绝服务端 JS（`$where / $function / $accumulator`）与写入型聚合（`$out / $merge`）。
5. 超时、行数与字节上限、游标强制关闭，保证主进程与界面不冻结。
6. AI 新增只读工具 `ops_mongodb_find` 与 `ops_mongodb_aggregate`。

### 不做

* 不做写操作、DDL、索引管理、用户角色管理、任意 `db.command`。
* 不做 change stream、事务、GridFS、备份恢复、profiling、`explain` 可视化。
* 不纳入巡检、定时任务、告警、诊断剧本、SQL 优化、仪表盘与趋势。
* 不支持 X.509 / LDAP / Kerberos / AWS IAM 等非密码认证。
* 不持久化 Mongo 标签页（重启后不恢复）。
* 不新增原生依赖；不打包、不发布、不提交 Git。

## 2. 契约

```ts
export type ConnectionType = 'mysql' | 'postgres' | 'redis' | 'ssh' | 'sqlite' | 'mongodb'

export interface ConnectionSummary {
  // 现有字段...
  /** MongoDB 连接串（不含密码）；其他类型为空 */
  mongoUri: string
}

export interface ConnectionInput {
  // 现有字段...
  mongoUri?: string
}

export interface ConnectionPortable {
  // 现有字段...
  mongoUri?: string
}
```

查询契约：

```ts
export type MongoOperation = 'find' | 'aggregate' | 'count' | 'distinct'

export interface MongoObjectInput { connectionId: string }
export interface MongoCollectionInput { connectionId: string; database: string }
export interface MongoIndexInput { connectionId: string; database: string; collection: string }

export interface MongoDatabaseInfo { name: string; fallback: boolean }
export interface MongoCollectionInfo { name: string; type: 'collection' | 'view' }
export interface MongoIndexInfo { name: string; keys: string; unique: boolean }

export interface MongoFindInput {
  connectionId: string
  database: string
  collection: string
  filter?: Record<string, unknown>
  projection?: Record<string, unknown>
  sort?: Record<string, unknown>
  limit?: number
  skip?: number
}

export interface MongoAggregateInput {
  connectionId: string
  database: string
  collection: string
  pipeline: Record<string, unknown>[]
  limit?: number
}

export interface MongoCountInput {
  connectionId: string
  database: string
  collection: string
  filter?: Record<string, unknown>
}

export interface MongoDistinctInput {
  connectionId: string
  database: string
  collection: string
  field: string
  filter?: Record<string, unknown>
}

export interface MongoQueryResult {
  columns: string[]
  rows: QueryCell[][]
  rowCount: number
  durationMs: number
  truncated: boolean
  /** canonical EJSON 文本，用于 JSON 视图与导出 */
  json: string
}
```

* `DesktopApi.mongodb` 新增 `databases / collections / indexes / find / aggregate / count / distinct`。
* `AiWorkspaceAction` 新增 `mongo_result`，供 AI 工具把结果落到 Mongo 工作区。

## 3. 主进程

### 3.1 连接串与目标

* 新增纯函数 `mongodb-uri.ts`：
  * 仅接受 `mongodb://` / `mongodb+srv://`；
  * 连接串中出现密码（`user:pass@`）时拒绝，提示密码填写在密码框；
  * 解析出展示用 `host / port / username / database`；多节点时取第一个 seed，`mongodb+srv` 默认端口 27017；
  * 连接串原样保存（去除首尾空白），密码只在密钥库。
* `mongodb.connector.ts`：
  * `buildMongoUri(uri, password)`：使用 `new URL` 注入密码（单节点）；多节点时在 authority 的 userinfo 位置拼接百分号编码后的密码；
  * `testMongoConnection`：`serverSelectionTimeoutMS 8000`、`connectTimeoutMS 8000`，`ping` 后关闭；
  * 查询统一 `maxTimeMS 15000`、`socketTimeoutMS 20000`（驱动 7 已废弃客户端级 `timeoutMS`），游标 `finally close()`；
  * `find`：默认 limit 200、上限 2000；`aggregate`：默认取 200 条后关闭游标；
  * `count` / `distinct` 复用结果结构；
  * `databases`：`listDatabases`，权限不足（code 13）时回退为连接串默认库并标记 `fallback=true`；
  * `collections`：`listCollections` 区分 `collection / view`；
  * `indexes`：名称、字段、唯一性；
  * 文档归一化：`Date` → ISO、ObjectId → hex、Long / Decimal128 → 字符串、Binary → `0x` hex，嵌套对象 / 数组 → 紧凑 JSON 字符串；表格列取顶层字段并集（上限 50，`_id` 优先）；JSON 视图使用 `EJSON` canonical 文本，超过 5 MB 截断。

### 3.2 只读守卫

新增 `mongodb-guard.ts`：

* `parseMongoJsonText(text, label)`：文本 ≤ 256 KB、`JSON.parse` 后必须是对象 / 数组、嵌套深度 ≤ 20。
* `assertReadOnlyFilter(filter)`：递归拒绝 `$where / $function / $accumulator`。
* `assertReadOnlyPipeline(pipeline)`：数组、阶段 ≤ 30、每阶段单键对象；拒绝 `$out / $merge`；递归拒绝服务端 JS 操作符。
* `assertMongoName(value, label)`：非空、长度上限、拒绝空字符。
* 守卫在服务层对 IPC 与 AI 两条入口同时生效。

### 3.3 服务与 IPC

* 新增 `mongodb.service.ts`：按 `connectionId` 取连接、校验类型为 `mongodb`、读取密码、构造目标并调用连接器。
* `connection.service`：`validate` 增加 mongodb 分支（连接串解析、`readonly` 强制 true、`filePath=''`）；`testConnection` 增加 mongodb 分支；保存时仅写密码。
* `connection-io`：导入导出携带 `mongoUri`（不含密码）；去重键为 `mongodb|name|mongoUri`。
* 新增 `mongodb.controller.ts` 并注册到 `main/index.ts`；preload 暴露 `window.api.mongodb`。

## 4. 渲染层

* 连接表单：第六类型 MongoDB；显示「连接串」与「密码」，隐藏主机 / 端口 / 用户名 / 数据库；只读强制勾选。
* 连接树 / 命令面板 / 空状态：MongoDB 图标、标签、连接串摘要；点击打开 Mongo 工作区。
* `workspace.store` 新增 `MongoTab`：
  * 字段：`database / collection / operation / input / field / limit / result / error / running / resultView ('table'|'json') / lastRun`；
  * 动作：`openMongoTab`、`updateMongoTab`、`runMongo`、`applyMongoResult`、`setMongoResultView`；
  * 历史：独立 `ops:mongo-history:v1`，记录连接、库、集合、操作与输入；
  * 持久化：Mongo 标签不写入 `tab-persistence`，活动标签为 Mongo 时回退到首个 SQL 标签。
* `MongoWorkspace`：
  * 顶部：连接名、MongoDB 标识、对象浏览开关；
  * 工具栏：数据库选择、集合选择、操作（find / aggregate / count / distinct）、limit、执行；
  * 编辑区：JSON 文本框（filter / pipeline）或 distinct 字段输入；
  * 结果区：表格 / JSON 切换、行数与耗时、截断提示、错误提示；
  * 对象浏览：数据库列表、集合 / 视图列表、索引列表；点击集合回填；
  * 历史：最近记录，点击回填；
  * 导出：JSON（EJSON 文本）与 CSV（顶层标量列）。
* `WorkspaceArea` 增加 `mongo` 渲染分支；关闭 / 激活 / 重命名沿用现有逻辑。

## 5. AI

* 新增只读工具：
  * `ops_mongodb_find`：connectionId、database、collection、filter、projection、sort、limit；
  * `ops_mongodb_aggregate`：connectionId、database、collection、pipeline、limit。
* 执行结果通过 `mongo_result` 推送到 Mongo 工作区，聊天只返回摘要。
* `ops_list_connections` 自动包含 MongoDB；scope 仍按 connectionId 校验。
* 不新增写工具；诊断、巡检、定时任务、告警、SQL 优化继续排除 MongoDB。

## 6. 安全

1. 只暴露读方法，结构上不存在写入口；建议服务端使用 `read` 角色。
2. 参数递归拒绝 `$where / $function / $accumulator`；不提供 `db.command / eval / mapReduce`。
3. 聚合拒绝 `$out / $merge`，阶段数与 JSON 大小 / 深度受限。
4. 超时与上限：`maxTimeMS 15s`、默认 200 条 / 上限 2000、结果 ≤ 5 MB、游标强制关闭。
5. 密码仅密文；连接串禁止内嵌密码；导出不含密码；错误信息不打印完整连接串。
6. 数据库 / 集合名称做基础校验，权限由服务端账号决定。

## 7. 验收

* **MDB-01** 使用 `mongodb://` 与 `mongodb+srv://` 连接串创建连接；密码错误、超时、TLS 错误提示可读；连接串含密码被拒绝。
* **MDB-02** 浏览数据库 / 集合 / 视图 / 索引；`listDatabases` 权限不足时回退默认库。
* **MDB-03** `find` 支持 filter / projection / sort / skip / limit；表格与 JSON 视图正常；超限截断有提示。
* **MDB-04** `aggregate` 正常；`$out / $merge / $function / $accumulator` 与 filter 中的 `$where` 被拒绝。
* **MDB-05** `count / distinct` 正常；慢查询 15 秒内终止，界面不冻结，游标释放。
* **MDB-06** 应用不存在任何写入口；可写账号也无法从本应用执行写操作。
* **MDB-07** 结果可导出 JSON（EJSON）与 CSV；历史可回填。
* **MDB-08** AI `ops_mongodb_find / ops_mongodb_aggregate` 只读、scope 内可用，越权与写请求被拒绝。
* **MDB-09** 打包无原生模块，应用启动、查询与退出正常。

## 8. 测试策略

* 纯函数：连接串解析 / 密码拒绝、filter 与 pipeline 守卫、文档归一化、结果列并集。
* 契约：连接导出去密码、导入校验、去重键。
* UI：不引入端到端测试；手工验证标签打开、对象浏览、执行与导出。
* 集成：`MONGODB_URI` 环境变量门控；已在 Docker `mongo:7` 上验证连接、对象浏览、find / aggregate / count / distinct 与视图读取。
