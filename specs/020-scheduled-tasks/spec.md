# 020 定时任务（P5.3.2）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 本 spec 覆盖 P5.3「运维自动化」的第二个增量：cron 调度、暂停 / 恢复、运行历史、失败重试与任务级并发限制。

## 1. 背景与目标

P5.3.1 的巡检中心解决了「批量执行 + 汇总报告」，但每次仍需人工点按。P5.3.2 把巡检模板变成可调度的本地任务：

* 每个任务绑定一个内置只读巡检模板与一组连接。
* 按 5 段 cron（分 时 日 月 周）在本地时间触发。
* 支持暂停 / 恢复、立即执行、运行历史、失败重试、任务级并发限制。
* 任务与历史持久化到应用数据目录，重启后继续调度，历史可回放。

任务只调用 P5.3.1 的固定模板执行链路，不接受自定义 SQL、Redis 命令或 SSH 命令；写操作仍走 009 审批，本增量不新增任何写入口。

## 2. 范围（做 / 不做）

### 做

1. 新增「定时任务」视图，入口位于左侧图标栏与命令面板。
2. 任务模型：名称、巡检模板、目标连接、cron、启用状态、失败重试次数、并发上限。
3. cron 校验与预览：仅接受 5 段表达式，保存前返回未来 3 次执行时间。
4. 任务 CRUD：新建、编辑、删除；删除同时清理该任务运行历史。
5. 暂停 / 恢复：暂停后不再触发，但仍可手动立即执行。
6. 调度器：应用启动时恢复启用任务，退出时停止全部定时器；关闭期间错过的执行不补跑。
7. 立即执行：与定时触发共用同一并发限制、重试与历史记录。
8. 失败重试：仅重试失败连接，最多 3 次，重试间隔固定 2 秒；成功连接不重复执行。
9. 并发限制：同一任务允许同时运行的实例数 1–3；达到上限时定时触发记为「已跳过」，手动触发直接拒绝。
10. 运行历史：记录触发方式、状态（成功 / 部分失败 / 失败 / 已跳过）、耗时、尝试次数、成功 / 失败数量与逐连接结果；最多保留 200 条。
11. 渲染层实时刷新：任务与历史变更通过 IPC 事件通知，视图自动更新。

### 不做

* 不做阈值规则、告警与站内通知（P5.3.3）。
* 不开放自定义 SQL、脚本、Redis / SSH 命令。
* 不做任务依赖编排、任务链、失败告警升级。
* 不做秒级 cron、时区选择、节假日历法；统一使用系统本地时区与分钟粒度。
* 不做应用关闭期间的补跑（catch-up）。
* 不做运行报告明细导出；历史只保留汇总与逐连接结果摘要（P5.3.1 报告仍需手动巡检后导出）。

## 3. 用户故事

1. 作为运维，我创建「每天 02:00 检查 3 个 MySQL 表容量」的任务，第二天早上在历史里看到执行结果。
2. 作为值班人员，我临时暂停每 15 分钟的主机指标任务，避免维护窗口内产生噪音，恢复后继续按计划执行。
3. 作为 PostgreSQL 用户，我复用「数据库容量」模板创建任务，任务只允许选择 PostgreSQL 连接。
4. 作为运维，某台主机短暂超时，任务自动重试失败主机 1 次，成功主机不重复执行。
5. 作为运维，上一次巡检尚未结束时定时器再次触发，我在历史里看到一条「已跳过」记录而不是并发执行。
6. 作为审计人员，我查看任务历史，确认每次运行的触发方式、耗时、尝试次数与失败原因。
7. 作为用户，我关闭并重开应用，启用任务继续按时触发，历史仍在。

## 4. 界面与交互

### 4.1 入口与布局

* 左侧图标栏新增「定时任务」按钮，与工作台、巡检中心、AI、设置并列。
* 命令面板新增「打开定时任务」操作。
* 页面头部：标题、说明、「新建任务」按钮。
* 主体两列：左侧任务列表（名称、模板、状态、下次执行），右侧任务详情、操作区与运行历史。

### 4.2 任务列表

* 每项显示：名称、模板名、启用 / 暂停 / 运行中状态、cron、下次执行时间。
* 选中项高亮；无任务时显示空状态与新建入口。
* 运行中的任务显示加载标记，避免误以为未触发。

### 4.3 任务详情与操作

* 详情显示：模板、连接列表、cron、下次执行、重试次数、并发上限、最近一次结果。
* 操作：立即执行、暂停 / 恢复、编辑、删除。
* 删除需二次确认；删除后清理该任务历史并停止调度。
* 立即执行在达到并发上限时提示，不产生运行记录。

### 4.4 新建 / 编辑对话框

* 字段：任务名称、巡检模板、目标连接（按模板类型过滤，多选 1–10）、cron 表达式、失败重试次数（0–3）、并发上限（1–3）、是否启用。
* 模板切换时清空已选连接，避免类型不匹配。
* cron 输入实时预览未来 3 次执行时间；非法表达式显示错误并禁用保存。
* 提供常用 cron 预设：每小时、每天 02:00、每周一 09:00、每 15 分钟。
* 保存成功后关闭对话框并选中该任务。

### 4.5 运行历史

* 按开始时间倒序展示：状态、触发方式、开始时间、耗时、尝试次数、成功 / 失败数量。
* 失败或部分失败时展示失败连接与原因；已跳过展示跳过原因。
* 提供刷新按钮；任务运行期间由 IPC 事件自动刷新。

## 5. 接口契约

```ts
export interface ScheduledTaskInput {
  id?: string
  name: string
  templateId: string
  connectionIds: string[]
  /** 5 段 cron：分 时 日 月 周 */
  cron: string
  enabled: boolean
  /** 失败连接重试次数，0–3 */
  maxRetries: number
  /** 同一任务允许同时运行的实例数，1–3 */
  concurrency: number
}

export type ScheduledRunStatus = 'success' | 'partial' | 'failed' | 'skipped'

export interface ScheduledRunConnectionResult {
  connectionId: string
  name: string
  ok: boolean
  durationMs: number
  error?: string
}

export interface ScheduledRunRecord {
  id: string
  taskId: string
  taskName: string
  templateId: string
  templateName: string
  trigger: 'schedule' | 'manual'
  status: ScheduledRunStatus
  startedAt: string
  finishedAt: string
  durationMs: number
  /** 实际执行次数（含重试） */
  attempts: number
  successCount: number
  failureCount: number
  /** skipped 的跳过原因或批次级失败原因 */
  message?: string
  items: ScheduledRunConnectionResult[]
}

export interface ScheduledTask {
  id: string
  name: string
  templateId: string
  templateName: string
  connectionIds: string[]
  cron: string
  enabled: boolean
  maxRetries: number
  concurrency: number
  createdAt: string
  updatedAt: string
  /** 仅启用任务返回，暂停或表达式无效为 null */
  nextRunAt: string | null
  running: boolean
  lastRun: ScheduledRunRecord | null
}

export interface ScheduledCronPreview {
  valid: boolean
  error?: string
  nextRuns: string[]
}

export interface ScheduledRunQueryInput {
  taskId?: string
  limit?: number
}

export interface ScheduledRunAccepted {
  accepted: boolean
  message?: string
}

export interface ScheduledTaskToggleInput {
  id: string
  enabled: boolean
}

export interface ScheduledChangeEvent {
  type: 'tasks' | 'runs'
  taskId?: string
}
```

新增 IPC：

| 通道 | 入参 | 返回 |
|---|---|---|
| `scheduled:list` | 无 | `ScheduledTask[]` |
| `scheduled:save` | `ScheduledTaskInput` | `ScheduledTask` |
| `scheduled:remove` | `string` | `void` |
| `scheduled:setEnabled` | `ScheduledTaskToggleInput` | `ScheduledTask` |
| `scheduled:run` | `string` | `ScheduledRunAccepted` |
| `scheduled:runs` | `ScheduledRunQueryInput?` | `ScheduledRunRecord[]` |
| `scheduled:previewCron` | `string` | `ScheduledCronPreview` |
| `scheduled:changed`（事件） | — | `ScheduledChangeEvent` |

preload 暴露 `window.api.scheduled`，`onChange` 返回取消订阅函数。

## 6. 调度与执行

### 6.1 持久化

* 任务：`userData/scheduled-tasks.json`，沿用 `json-file` 的临时文件 + rename 原子写。
* 历史：`userData/scheduled-task-runs.json`，最多保留 200 条，超出丢弃最旧记录。
* 所有读改写通过串行队列执行，避免并发运行与界面操作互相覆盖。
* 读取时过滤结构非法的条目，避免单个坏条目导致整页不可用。

### 6.2 cron

* 使用 `croner` 解析与计算；仅接受 5 段表达式（分钟粒度）。
* 本地时区；不接受秒级字段与 `@daily` 等别名。
* 保存、启用、启动恢复前校验；表达式无效的启用任务不创建定时器。

### 6.3 触发与并发

1. 定时器触发或用户立即执行。
2. 读取最新任务配置；任务不存在则忽略。
3. 若该任务当前运行数 ≥ 并发上限：定时触发写入「已跳过」历史；手动触发返回拒绝提示。
4. 否则占用一个并发额度，调用巡检执行链路。
5. 执行完成后释放额度并广播任务与历史变更。

同一任务的不同实例相互独立；不同任务之间不共享并发额度。

### 6.4 重试

* 首次执行全部连接；若存在失败连接且重试次数未用尽，等待 2 秒后仅重试失败连接。
* 重试结果按连接 ID 覆盖首次结果，最终报告回到原连接顺序。
* 每次重试都计入 `attempts`；最终状态按合并后的成功 / 失败数量判定。
* 批次级错误（模板不存在、连接被删除、类型不匹配）不重试，直接记为失败。

### 6.5 状态判定

| 条件 | 状态 |
|---|---|
| 全部连接成功 | `success` |
| 部分连接失败 | `partial` |
| 全部连接失败 | `failed` |
| 达到并发上限未执行 | `skipped` |

## 7. 权限与安全

1. 任务只能引用内置巡检模板 ID，渲染层不能提交 SQL 或命令。
2. 保存任务时校验连接存在且类型与模板一致；执行时巡检服务再次校验。
3. 调度器只调用 P5.3.1 只读执行链路，写操作仍走 009 审批，本增量不新增写入口。
4. 任务与历史不包含密码、私钥、连接串；连接仅记录 ID 与名称。
5. 删除任务同时删除其历史，避免残留敏感运行信息。
6. 渲染层只能通过白名单 IPC 操作任务，不能直接访问文件或调度器实例。

## 8. 验收标准

| 编号 | 类型 | 用例 | 预期 |
|---|---|---|---|
| P5.3-13 | 功能 | 新建任务并选择模板与连接 | 保存成功，列表显示下次执行时间 |
| P5.3-14 | 边界 | 输入非法或非 5 段 cron | 预览报错，保存被拒绝 |
| P5.3-15 | 功能 | 暂停 / 恢复任务 | 暂停后无定时触发，恢复后重新计算下次执行 |
| P5.3-16 | 功能 | 立即执行 | 生成手动触发历史，结果与手动巡检一致 |
| P5.3-17 | 功能 | 失败重试 | 仅失败连接重试，`attempts` 正确，成功连接不重复 |
| P5.3-18 | 边界 | 运行中再次触发 | 定时触发记录「已跳过」，手动触发被拒绝 |
| P5.3-19 | 功能 | 运行历史 | 倒序展示状态、耗时、尝试次数与失败原因 |
| P5.3-20 | 功能 | 重启应用 | 启用任务恢复调度，历史仍在 |
| P5.3-21 | 功能 | 删除任务 | 任务与历史清除，定时器停止 |
| P5.3-22 | 安全 | 连接类型与模板不匹配 | 保存被拒绝；运行时再次校验 |
| P5.3-23 | 安全 | 渲染层伪造模板 / cron | 服务层拒绝，不执行自定义语句 |
| P5.3-24 | 工程 | `npm run typecheck` / `npm test` / `npm run build` | 全部通过，既有测试不退化 |

## 9. 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 应用关闭期间错过执行 | 巡检缺口 | 明确不补跑；历史展示实际执行时间 |
| 本地时间 / 时区变化 | 触发时间偏移 | 统一本地时区；说明中提示 |
| 历史文件持续增长 | 磁盘占用 | 最多 200 条，超出裁剪 |
| 任务执行拖住退出 | 应用无法及时关闭 | 退出时停止定时器；执行中的查询由连接器超时兜底 |
| cron 表达式复杂 | 用户配置错误 | 仅接受 5 段，保存前预览未来 3 次执行 |
| 与巡检中心手动执行混淆 | 审计歧义 | 历史标记 `schedule` / `manual` 触发方式 |
