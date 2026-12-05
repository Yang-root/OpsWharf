# 019 巡检与批量报告（P5.3.1）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 本 spec 覆盖 P5.3「运维自动化」的第一个增量：内置只读巡检模板、批量执行与汇总报告。

## 1. 背景与目标

现有「批量多主机」弹窗只支持 MySQL 查询与 SSH 指标，且结果分散在弹窗中，无法形成可导出的巡检记录。P5.3.1 新增独立的「巡检中心」：

* 覆盖 MySQL / PostgreSQL / Redis / SSH 四类连接。
* 模板固定在主进程，界面只能选择模板与连接，不接受自定义 SQL / 命令。
* 逐台串行执行，单台失败不影响其他主机。
* 汇总为一份报告，可导出 JSON 或 Markdown，供交接与留档。

## 2. 范围（做 / 不做）

### 做

1. 新增「巡检中心」视图，入口位于左侧图标栏与命令面板。
2. 内置 10 个只读模板：
   * MySQL：表容量 Top 50、活动会话、关键状态指标。
   * PostgreSQL：表容量 Top 50、活动会话、数据库容量。
   * Redis：内存使用、键空间分布、主从状态。
   * SSH：主机资源指标。
3. 按模板类型筛选连接，多选最多 10 个；全选 / 清空。
4. 批量执行：先校验全部连接存在且类型匹配，再逐台串行执行。
5. 汇总报告：模板、开始时间、总耗时、成功 / 失败数、逐台结果。
6. 结果展示：SQL 表格、Redis 键值表格、SSH 指标网格、失败原因。
7. 导出报告：JSON 与 Markdown，使用系统保存对话框。

### 不做

* 不做定时调度、暂停 / 恢复、失败重试（P5.3.2）。
* 不做阈值规则、告警与通知（P5.3.3）。
* 不允许自定义巡检 SQL、Redis 命令或 SSH 命令。
* 不持久化巡检报告到应用数据目录；报告只保留在当前会话，由用户显式导出。
* 不替代既有「批量多主机」弹窗，P5.3.1 保留其入口，后续任务编排阶段再统一。
* 不做历史报告列表、报告对比与趋势图。

## 3. 用户故事

1. 作为运维，我打开巡检中心，选择「MySQL 表容量 Top 50」，勾选 3 个库，一次看到三台实例的表大小对比。
2. 作为 PostgreSQL 用户，我选择「数据库容量」，批量查看各实例当前库大小与用户表数量。
3. 作为 Redis 用户，我选择「内存使用」，查看各实例的 used_memory 与淘汰指标。
4. 作为运维，我选择「主机资源指标」，勾选 5 台 SSH 主机，查看负载、内存、磁盘与运行时长。
5. 作为值班人员，我把本次巡检报告导出为 Markdown，附到交接记录中。
6. 作为只读账号，我尝试用其他类型的连接执行模板，界面直接拦截或服务层报类型不匹配。

## 4. 界面与交互

### 4.1 入口与布局

* 左侧图标栏新增「巡检中心」按钮，与工作台、AI、设置并列。
* 命令面板新增「打开巡检中心」操作。
* 页面头部：标题、说明、报告存在时显示 JSON / Markdown 导出按钮。
* 主体两列：左侧模板列表（按类型分组），右侧连接选择、执行区与报告。

### 4.2 模板与连接

* 模板卡片显示名称、说明与选中状态；同一时间只能选择一个模板。
* 切换模板时清空已选连接与上一份报告。
* 目标连接只显示与模板类型一致的连接，展示名称、`host:port` 与只读标记。
* 最多选择 10 个连接；全选时超出上限自动截断并提示。
* 无可用连接时显示空状态，不隐藏模板。

### 4.3 执行与报告

* 「开始巡检（N）」执行期间显示 loading 并禁用重复点击。
* 报告头部显示模板名、开始时间、总耗时、成功 / 失败数量。
* 每台连接一条可折叠结果：
  * 成功：展示表格或指标网格与单台耗时。
  * 失败：默认展开，显示服务层返回的可读错误。
* SQL 结果展示列名与行数据，标注总行数与是否截断。
* Redis 结果统一为表格：INFO memory / replication 为「指标 / 值」，keyspace 为「数据库 / 键数量 / 过期键」。
* SSH 指标展示负载、CPU 核数、内存、磁盘、运行时长与累计流量。
* 导出成功后提示保存路径；取消导出提示「已取消导出」。

## 5. 接口契约

```ts
export type InspectionType = 'mysql' | 'postgres' | 'redis' | 'ssh'

export interface InspectionTemplateSummary {
  id: string
  type: InspectionType
  name: string
  description: string
}

export interface InspectionRunInput {
  templateId: string
  connectionIds: string[]
}

export interface InspectionQueryData {
  columns: string[]
  rows: QueryCell[][]
  rowCount: number
  truncated: boolean
}

export interface InspectionRedisData {
  columns: string[]
  rows: string[][]
}

export interface InspectionReportItem {
  connectionId: string
  name: string
  type: InspectionType
  ok: boolean
  durationMs: number
  error?: string
  query?: InspectionQueryData
  redis?: InspectionRedisData
  metrics?: SshMetrics
}

export interface InspectionReport {
  templateId: string
  templateName: string
  type: InspectionType
  startedAt: string
  durationMs: number
  successCount: number
  failureCount: number
  items: InspectionReportItem[]
}
```

新增 IPC：

| 通道 | 入参 | 返回 |
|---|---|---|
| `inspection:templates` | 无 | `InspectionTemplateSummary[]` |
| `inspection:run` | `InspectionRunInput` | `InspectionReport` |
| `inspection:exportReport` | `InspectionExportInput` | `InspectionExportResult` |

preload 暴露 `window.api.inspection`。

## 6. 模板与执行链路

| 模板 ID | 类型 | 执行方式 |
|---|---|---|
| `mysql-table-size` | MySQL | 固定 SQL：当前库表行数与占用空间 Top 50 |
| `mysql-activity` | MySQL | 固定 SQL：`information_schema.PROCESSLIST` 非 Sleep 会话 |
| `mysql-status` | MySQL | 固定 SQL：`SHOW GLOBAL STATUS` 关键指标 |
| `postgres-table-size` | PostgreSQL | 固定 SQL：`pg_stat_user_tables` 容量 Top 50 |
| `postgres-activity` | PostgreSQL | 固定 SQL：`pg_stat_activity` 非 idle 会话 |
| `postgres-database-size` | PostgreSQL | 固定 SQL：当前库大小与用户表数量 |
| `redis-memory` | Redis | 固定 `INFO memory` |
| `redis-keyspace` | Redis | 固定 `INFO keyspace` |
| `redis-replication` | Redis | 固定 `INFO replication` |
| `ssh-host-metrics` | SSH | 固定指标采集，不接受命令 |

执行顺序：

1. 校验模板存在。
2. 去重连接 ID，校验数量 1–10。
3. 读取连接配置，校验全部连接存在且类型与模板一致；任一不满足则整批不执行。
4. 逐台串行执行，记录单台耗时与错误。
5. 汇总成功 / 失败数量并返回报告。

## 7. 权限与安全

1. 模板 SQL、Redis INFO 分区与 SSH 采集逻辑全部固定在主进程，渲染层只传 `templateId` 与连接 ID。
2. SQL 模板必须通过 `assertReadOnlySql`，只允许 SELECT / SHOW。
3. PostgreSQL 查询沿用只读会话，`default_transaction_read_only = on` 兜底。
4. Redis 仅调用 `INFO` 固定分区，不经过用户命令白名单，也不开放 `CONFIG`、`MEMORY` 等高危命令。
5. SSH 只调用现有指标采集函数，不创建交互终端、不接受命令输入。
6. 报告不包含密码、私钥、连接串；仅包含连接名、主机展示信息与查询结果。
7. 报告不自动落盘，导出必须经过系统保存对话框。

## 8. 验收标准

| 编号 | 类型 | 用例 | 预期 |
|---|---|---|---|
| P5.3-01 | 功能 | 打开巡检中心 | 加载 10 个模板，并按四种类型分组 |
| P5.3-02 | 功能 | 选择 MySQL 模板 | 连接列表只显示 MySQL 连接 |
| P5.3-03 | 功能 | 勾选 3 个连接执行 | 逐台成功，报告显示 3 条结果与汇总 |
| P5.3-04 | 边界 | 选择超过 10 个连接 | 截断为 10 个并提示上限 |
| P5.3-05 | 边界 | 单台连接失败 | 该项标红并显示错误，其他主机继续 |
| P5.3-06 | 安全 | 连接类型与模板不匹配 | 整批拒绝，不执行任何语句 |
| P5.3-07 | 安全 | 渲染层伪造 templateId | 服务层拒绝，不执行自定义语句 |
| P5.3-08 | 功能 | Redis 巡检 | 键空间 / 内存 / 主从结果以表格展示 |
| P5.3-09 | 功能 | SSH 巡检 | 指标网格与 Markdown 导出内容完整 |
| P5.3-10 | 功能 | 导出 JSON / Markdown | 保存成功，内容包含模板、时间与逐台结果 |
| P5.3-11 | 边界 | 无可用连接 / 模板加载失败 | 显示空状态或错误，不崩溃 |
| P5.3-12 | 工程 | `npm run typecheck` / `npm test` / `npm run build` | 全部通过，既有测试不退化 |

## 9. 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 巡检串行耗时较长 | 用户误以为卡死 | 执行态 loading、逐台耗时与失败即继续 |
| 大表 / 大实例查询慢 | 单台超时 | 沿用连接器超时与 LIMIT；失败只影响该项 |
| Redis INFO 字段随版本变化 | 展示字段缺失 | 按行解析，不依赖固定字段名 |
| 报告体积过大 | 导出文件过大 | SQL 模板均带 LIMIT；Redis INFO 最多 200 行 |
| 与既有批量弹窗能力重叠 | 入口重复 | 本增量保留旧入口，P5.3.2 任务编排时统一收敛 |
