# 021 告警与通知（P5.3.3）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 本 spec 覆盖 P5.3「运维自动化」的第三个增量：阈值规则、站内通知、与任务运行记录关联。

## 1. 背景与目标

P5.3.2 已让巡检可按 cron 自动执行并保留运行历史，但结果仍需人工打开历史查看。P5.3.3 在运行结束后自动判定阈值并生成站内通知：

* 规则绑定内置巡检模板，可选限定连接范围。
* 指标来自巡检结果本身：失败连接数、结果行数、SSH 内存 / 磁盘使用率、负载。
* 同规则同目标在冷却期内只通知一次，避免定时任务反复刷屏。
* 通知持久化，支持未读 / 已读 / 全部已读 / 清空，并关联任务、运行记录与连接。

本增量只读取巡检结果并做本地判定，不执行任何 SQL、Redis 或 SSH 命令，不新增写入口；通知仅做站内，不接邮件、Webhook 等外部渠道。

## 2. 范围（做 / 不做）

### 做

1. 新增「告警与通知」视图，入口位于左侧图标栏（带未读角标）与命令面板。
2. 规则模型：名称、巡检模板、目标连接（空表示全部）、指标、比较符、阈值、严重级别、冷却分钟、启用状态。
3. 指标集：失败连接数（运行级）、结果行数（连接级）、内存使用率、磁盘使用率、1 分钟负载、每核负载。
4. 指标与模板类型绑定：SSH 模板提供资源指标，MySQL / PostgreSQL / Redis 提供失败数与行数。
5. 规则 CRUD 与暂停 / 恢复；规则或模板被删除后不再评估。
6. 定时任务（含手动立即执行）运行结束后评估规则；命中且不在冷却期时生成通知。
7. 批次级失败（模板不存在、连接被删除等）按失败连接数评估，逐连接指标跳过。
8. 通知模型：规则快照、严重级别、实际值、条件、连接、任务、运行记录、模板、时间、已读状态。
9. 通知操作：单条 / 批量已读、全部已读、清空；未读数实时同步到图标栏角标。
10. 规则、冷却状态与通知落盘，重启后保留；通知最多 200 条。

### 不做

* 不接邮件、短信、Webhook、IM 等外部通知渠道。
* 不新增自定义 SQL、脚本、Redis / SSH 命令或写操作入口。
* 不做告警升级、值班表、静默窗口、告警聚合与降噪策略（除冷却外）。
* 不做任意字段阈值；指标固定为本文档列出的枚举。
* 不回溯历史运行补发通知；仅在新的运行结束时评估。
* 不做通知导出与外部检索。

## 3. 用户故事

1. 作为运维，我给「主机资源指标」模板配置「内存使用率 > 85%」规则，定时任务运行后收到站内通知。
2. 作为 DBA，我配置「失败连接数 > 0」规则，任何连接巡检失败都会产生通知，并可直接看到关联任务与运行记录。
3. 作为值班人员，同一台主机持续高负载时，冷却期内只看到一条通知，避免刷屏。
4. 作为用户，我暂停某条规则后不再收到其通知，恢复后下次运行继续评估。
5. 作为审计人员，我查看通知可以看到规则名、实际值、阈值、连接、任务名与运行记录 ID。
6. 作为用户，我在图标栏看到未读数，进入告警视图批量已读或清空。
7. 作为用户，我重启应用后规则、冷却状态与未读通知都还在。

## 4. 界面与交互

### 4.1 入口与布局

* 左侧图标栏新增「告警与通知」按钮（Bell 图标），有未读时显示数量角标。
* 命令面板新增「打开告警与通知」操作。
* 页面头部：标题、说明、「全部已读」「清空通知」按钮。
* 主体两列：左侧阈值规则列表，右侧站内通知流。

### 4.2 阈值规则

* 规则卡片显示：名称、严重级别、启用 / 暂停状态、条件（如「内存使用率 > 85%」）、模板名、连接范围。
* 操作：新建、编辑、暂停 / 恢复、删除（二次确认）。
* 删除规则只停止后续评估并清理冷却状态，已产生的通知保留。
* 无规则时显示空状态与新建入口。
* 保存成功后展示提示，列表即时刷新。

### 4.3 规则对话框

* 字段：规则名称（≤ 40 字符）、巡检模板、目标连接（按模板类型过滤，可留空表示全部，最多 10 个）、指标、比较符、阈值、严重级别、冷却分钟、是否启用。
* 指标选项随模板类型变化；切换模板时重置指标与已选连接。
* 阈值为有限数值，绝对值上限 10 亿；冷却 0–1440 分钟，0 表示不冷却。
* 保存前校验指标与模板类型匹配；不匹配时禁用保存并提示。

### 4.4 站内通知

* 默认展示最近 200 条，按时间倒序；支持「全部 / 未读」筛选。
* 单条显示：严重级别、规则名、消息（连接 / 任务 + 指标实际值与条件）、时间、任务与运行记录关联、已读标记。
* 未读项有视觉强调；单条可「标为已读」。
* 「全部已读」在未读数为 0 时禁用；「清空通知」需二次确认。
* 新通知通过 IPC 事件实时推送，列表与角标自动刷新。

## 5. 接口契约

```ts
export type AlertMetric =
  | 'runFailureCount'
  | 'rowCount'
  | 'memoryPercent'
  | 'diskPercent'
  | 'load1'
  | 'loadPerCpu'

export type AlertOperator = 'gt' | 'gte' | 'lt' | 'lte'
export type AlertSeverity = 'warning' | 'critical'

export interface AlertRuleInput {
  id?: string
  name: string
  templateId: string
  /** 空数组表示该模板下全部连接 */
  connectionIds: string[]
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  /** 同一规则同一目标的冷却分钟，0 表示不冷却 */
  cooldownMinutes: number
  severity: AlertSeverity
  enabled: boolean
}

export interface AlertRule extends Omit<AlertRuleInput, 'id'> {
  id: string
  templateName: string
  createdAt: string
  updatedAt: string
}

export interface AlertNotification {
  id: string
  ruleId: string
  ruleName: string
  severity: AlertSeverity
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  /** 触发时的实际值 */
  value: number
  connectionId?: string
  connectionName?: string
  taskId?: string
  taskName?: string
  runId?: string
  templateId: string
  templateName: string
  message: string
  createdAt: string
  read: boolean
}

export interface NotificationList {
  items: AlertNotification[]
  unreadCount: number
}

export interface NotificationQueryInput {
  limit?: number
}

export interface AlertRuleToggleInput {
  id: string
  enabled: boolean
}

export interface AlertsChangeEvent {
  type: 'rules' | 'notifications'
}
```

新增 IPC：

| 通道 | 入参 | 返回 |
|---|---|---|
| `alerts:listRules` | 无 | `AlertRule[]` |
| `alerts:saveRule` | `AlertRuleInput` | `AlertRule` |
| `alerts:removeRule` | `string` | `void` |
| `alerts:setRuleEnabled` | `AlertRuleToggleInput` | `AlertRule` |
| `alerts:notifications` | `NotificationQueryInput?` | `NotificationList` |
| `alerts:markRead` | `string[]` | `NotificationList` |
| `alerts:markAllRead` | 无 | `NotificationList` |
| `alerts:clearNotifications` | 无 | `NotificationList` |
| `alerts:changed`（事件） | — | `AlertsChangeEvent` |

preload 暴露 `window.api.alerts`，`onChange` 返回取消订阅函数。

## 6. 判定与执行

### 6.1 指标定义

| 指标 | 粒度 | 适用模板 | 取值 | 单位 |
|---|---|---|---|---|
| `runFailureCount` | 运行级 | 全部 | 目标范围内失败连接数 | — |
| `rowCount` | 连接级 | MySQL / PostgreSQL / Redis | SQL `rowCount`；Redis 为结果行数 | 行 |
| `memoryPercent` | 连接级 | SSH | `memoryUsed / memoryTotal × 100` | % |
| `diskPercent` | 连接级 | SSH | `diskUsed / diskTotal × 100` | % |
| `load1` | 连接级 | SSH | `load1` | — |
| `loadPerCpu` | 连接级 | SSH | `load1 / cpuCount` | — |

比较符：`gt`（>）、`gte`（≥）、`lt`（<）、`lte`（≤）。

### 6.2 评估规则

1. 定时任务（含手动立即执行）完成并写入运行记录后触发评估。
2. 只评估 `enabled` 且 `templateId` 与运行任务模板一致的规则。
3. 规则限定连接时，只评估该任务目标连接与规则连接的交集；交集为空则跳过该规则。
4. `runFailureCount` 每次运行最多产生一条候选；批次级失败按目标范围内全部连接数计入失败。
5. 连接级指标只评估成功且数据完整的连接项；指标缺失（如未取到内存总量）时跳过。
6. 命中后检查冷却：`ruleId + connectionId`（运行级使用 `ruleId:*`）为键，冷却期内不重复通知。
7. 通知写入后广播 `alerts:changed`；无命中或全部处于冷却期时不广播。

### 6.3 冷却

* 冷却单位为分钟，范围 0–1440；0 表示每次命中都通知。
* 冷却状态与规则同文件持久化，应用重启后仍然生效。
* 写入冷却状态时顺带清理：规则已删除、或最后触发时间超过 48 小时的键。

### 6.4 持久化

* 规则与冷却：`userData/alert-rules.json`，沿用 `json-file` 的临时文件 + rename 原子写。
* 通知：`userData/notifications.json`，最多保留 200 条，超出丢弃最旧记录。
* 所有读改写通过串行队列执行，避免多个任务并发评估互相覆盖。
* 读取时过滤结构非法的条目，避免单个坏条目导致整页不可用。

## 7. 权限与安全

1. 规则只能引用内置巡检模板 ID 与枚举指标，渲染层不能提交 SQL、命令或任意字段名。
2. 保存规则时校验模板存在、指标与模板类型匹配、连接存在且类型一致。
3. 评估只消费已产生的巡检报告，不触发新的查询或命令。
4. 规则与通知不包含密码、私钥、连接串；连接只记录 ID 与名称。
5. 渲染层只能通过白名单 IPC 操作规则与通知，不能直接访问文件。
6. 本增量不新增写操作入口，写操作仍走 009 审批。

## 8. 验收标准

| 编号 | 类型 | 用例 | 预期 |
|---|---|---|---|
| P5.3-25 | 功能 | 新建 SSH 内存使用率规则并启用 | 保存成功，列表显示条件与模板 |
| P5.3-26 | 边界 | 指标与模板类型不匹配 | 保存被拒绝；界面禁用保存 |
| P5.3-27 | 功能 | 定时任务运行命中阈值 | 生成一条未读通知，角标 +1 |
| P5.3-28 | 功能 | 运行未命中阈值 | 不产生通知 |
| P5.3-29 | 边界 | 冷却期内重复命中 | 仅保留首次通知，冷却过后恢复 |
| P5.3-30 | 功能 | 失败连接数规则与批次级失败 | 批次级失败按失败连接数评估 |
| P5.3-31 | 功能 | 单条已读 / 全部已读 / 清空 | 未读数与列表同步更新 |
| P5.3-32 | 功能 | 通知关联信息 | 展示任务、运行记录与连接 |
| P5.3-33 | 功能 | 暂停 / 删除规则 | 后续运行不再产生该规则通知 |
| P5.3-34 | 安全 | 渲染层伪造模板、指标或连接 | 服务层拒绝；不执行任何语句 |
| P5.3-35 | 持久化 | 重启应用 | 规则、冷却状态与通知保留，未读数正确 |
| P5.3-36 | 工程 | `npm run typecheck` / `npm test` / `npm run build` | 全部通过，既有测试不退化 |

## 9. 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 阈值配置不当 | 告警噪音或漏报 | 提供冷却；默认不启用规则；条件文案明确 |
| 通知文件持续增长 | 磁盘占用 | 最多 200 条，超出裁剪 |
| 多个任务并发评估 | 通知或冷却状态覆盖 | 统一串行读改写 |
| 指标缺失 | 误判为正常 | 缺失数据跳过评估，不产生通知 |
| 仅站内通知 | 无人值守时可能错过 | 图标栏未读角标；外部渠道留待后续阶段 |
