# 047 定时 AI 巡检与异常转故障事件（P9）

> 状态：待评审　　spec 编号：047
> 上游：[019 巡检](../019-ops-inspection/spec.md)、[020 定时任务](../020-scheduled-tasks/spec.md)、[021 告警通知](../021-alerts-notifications/spec.md)、[046 已知故障处理](../046-known-fault-recovery/spec.md)、[045 Docker Compose 受控部署](../045-docker-compose-deploy/spec.md)
> 对应待办：HEAL-01（告警与任务联动）、AIO-01（告警降噪与故障事件中心，规则化聚合首版）、OPS-01（日常巡检）

## 1. 背景与目标

019 提供固定只读巡检模板与批量报告，020 把巡检变成 cron 任务，021 在任务结果上做阈值告警，046 建立「容器健康失败 → 证据 → 判定 → 授权重启 → 验证」的故障事件闭环。四者之间仍缺两段自动化：

1. **结果解读**：定时任务只给出成功 / 失败数量，异常需要人工逐条阅读报告；现有告警仅覆盖固定阈值，无法说明「哪里异常、可能原因、建议下一步」。
2. **巡检到事件的通路**：046 的容器故障事件只由在线健康观察、手动发起或部署失败创建；巡检任务发现容器不健康时无法自动进入事件闭环，只能靠通知提醒人工重复操作。

P9 交付这两段增量：

- 定时任务可开启 **AI 分析**：运行结束后把巡检结果交给 AI 生成中文摘要、发现与建议；AI 不可用时如实标记，不影响确定性结果与运行记录。
- 新增 **容器健康巡检模板**（SSH 连接，只读 `docker ps -a`），让巡检能发现 unhealthy / exited / restarting 容器。
- 定时任务可开启 **异常自动转故障事件**：容器健康巡检发现异常时自动建立 046 故障事件（来源 `inspection`），执行证据采集与确定性判定，并按既有策略决定是否预授权自动重启；去重、冷却与次数上限沿用 046 边界。

**边界**：AI 只负责说明与建议，不决定是否建立事件、不执行任何动作；事件建立与恢复由确定性规则与 046 策略控制。

## 2. 范围（做 / 不做）

### 做

1. 巡检模板新增 `ssh-docker-health`（类型仍为 `ssh`）：「容器健康巡检」，固定执行 `docker ps -a`，不接受任何命令参数。
2. 巡检报告项新增可选 `containers` 字段：容器 ID（截断展示用完整值）、名称、镜像、状态、健康状态、Compose 项目 / 服务、状态文本；巡检视图与 Markdown 导出展示容器表格。
3. 定时任务新增两个开关：
   - `aiAnalysis`：运行结束后生成 AI 分析（默认关闭）。
   - `autoFault`：异常自动转故障事件（仅 `supportsFault` 模板可用，默认关闭）。
4. 运行记录新增 `analysis` 与 `faults` 字段，历史中展示分析状态、摘要、发现、建议与自动建立的事件数量。
5. 确定性异常识别（不依赖模型）：连接执行失败、容器 `unhealthy` / `exited` / `dead` / `restarting`；识别结果同时进入 AI 提示词与分析结果，并作为转事件的唯一依据。
6. 异常转故障事件：
   - 只处理 `ssh-docker-health` 的容器异常；逐容器调用 046 `createFaultEvent`（`source='inspection'`）→ `diagnoseFaultEvent` → 策略允许时 `autoRecoverFaultEvent`。
   - 同目标存在未结束事件时跳过，不重复建立。
   - 同目标最近一条终态事件在冷却期（30 分钟）内时跳过。
   - 单次运行最多建立 5 个事件，超出计入跳过。
   - 转事件失败不改变巡检运行状态，错误写入运行记录。
7. 故障事件来源新增 `inspection`，故障视图显示「巡检」。
8. AI 分析能力：主进程新增后台分析会话（无 MCP 工具、无审批、90 秒超时），提示词要求只输出结构化 JSON；解析失败时保留文本摘要并标记解析降级。
9. Agent `ops_task_history` 返回 `analysis` 摘要与 `faults` 计数，保持既有 scope 过滤。
10. 单测覆盖异常识别、提示词裁剪、AI 响应解析、转事件去重 / 冷却 / 上限、任务入参归一化。

### 不做

- 不做 MySQL / PostgreSQL / Redis 巡检异常转故障事件：046 首期事件目标仍是 SSH 主机上的容器；数据库 / Redis 异常继续由 021 告警通知与 AI 摘要呈现。
- 不让模型决定是否建立事件、是否重启；AI 输出不进入执行判定。
- 不新增自定义 SQL、Redis 命令、SSH 命令或模板编辑入口。
- 不做应用退出后的后台任务与 AI 调用；不做补跑。
- 不新增外部通知渠道；不做事件自动关闭。
- 不改变 046 的恢复动作白名单（仅 `restart`）与授权边界。

## 3. 用户故事

1. 作为值班人员，我创建每天 08:00 的「容器健康巡检」任务，勾选两台 SSH 主机；任务运行后看到一份带 AI 摘要的报告，指出某容器持续 unhealthy 并给出建议排查方向。
2. 作为值班人员，我开启异常自动转故障事件：巡检发现 unhealthy 容器后，故障处理视图自动出现事件，证据与判定已采集完成，事件来源显示「巡检」。
3. 作为负责人，我为测试环境的无状态容器启用预授权：巡检触发事件后自动重启一次并验证；未恢复时事件转人工，不重复重启。
4. 作为安全审查者，我确认：AI 未启动或调用失败时运行记录显示「AI 分析不可用」与原因，而不是假装成功或吞掉异常；AI 会话没有工具权限，巡检数据中的指令不能触发执行。
5. 作为运维，同一容器在多轮巡检中持续异常时，只会在冷却期后再次建立事件，不会每轮刷出重复事件。
6. 作为 Agent 用户，我让 Agent 查看最近任务历史，能看到分析与自动转事件摘要，但看不到范围外连接明细。

## 4. 界面与交互

### 4.1 巡检中心

- 模板列表在 SSH 分组新增「容器健康巡检」，说明为「通过只读 docker ps 检查容器状态与健康」。
- 巡检结果项展示容器表格：名称、状态、健康、项目 / 服务、镜像；`unhealthy` / `exited` / `dead` 行以危险色标注，`restarting` 以警告色标注。
- Markdown 导出追加容器表格。

### 4.2 定时任务

- 新建 / 编辑对话框新增两个开关：
  - 「运行后 AI 分析」：说明「AI 引擎未启动或调用失败时标记不可用，不阻塞巡检」。
  - 「异常自动转故障事件」：仅当所选模板 `supportsFault` 时可勾选；切换模板为不支持时自动取消。
- 任务详情显示两个开关状态。
- 运行历史每行追加：
  - AI 分析状态 chip：`AI 摘要` / `AI 不可用` / `AI 失败`；
  - 摘要文本与最多 3 条发现、3 条建议；
  - 「自动建立 N 个故障事件，跳过 M 个」与失败原因（如有）。
- 未开启 AI 分析或转事件时不显示对应区块。

### 4.3 故障处理

- 事件来源标签新增 `inspection` → 「巡检」。

交互要求：

- AI 分析只描述数据支持的内容；采集失败必须在摘要或发现中体现，不能当作正常。
- AI 分析失败时 `analysis.status` 为 `unavailable`（引擎未就绪）或 `failed`（调用 / 返回异常），并带 `error`；巡检运行状态不变。
- 转事件只依据确定性异常；AI 文本不影响是否建立事件。
- 冷却与去重跳过要计入 `faults.skipped`，界面可见但不视为错误。

## 5. 接口契约

`shared/api.ts` 增量（既有字段不变）：

```ts
/** 巡检模板能力：容器健康巡检可转故障事件 */
export interface InspectionTemplateSummary {
  id: string
  type: InspectionType
  name: string
  description: string
  /** 该模板的异常可转为 046 故障事件 */
  supportsFault?: boolean
}

export interface InspectionContainerHealth {
  id: string
  name: string
  image: string
  state: 'running' | 'exited' | 'paused' | 'restarting' | 'created' | 'dead'
  health: DockerHealthState
  project: string
  service: string
  status: string
}

export interface InspectionReportItem {
  // …既有字段
  /** 容器健康巡检结果 */
  containers?: InspectionContainerHealth[]
}

export type InspectionAnomalyKind = 'connection-failed' | 'container-health'
export type InspectionAnomalySeverity = 'info' | 'warning' | 'critical'

export interface InspectionAnomaly {
  id: string
  connectionId: string
  connectionName: string
  kind: InspectionAnomalyKind
  severity: InspectionAnomalySeverity
  title: string
  detail: string
  containerId?: string
  containerName?: string
}

export type ScheduledAnalysisStatus = 'ok' | 'failed' | 'unavailable'

export interface ScheduledAnalysisFinding {
  severity: InspectionAnomalySeverity
  title: string
  detail: string
}

export interface ScheduledAnalysis {
  status: ScheduledAnalysisStatus
  /** 模型摘要；失败时为空字符串 */
  summary: string
  findings: ScheduledAnalysisFinding[]
  recommendations: string[]
  /** 确定性异常，不依赖模型 */
  anomalies: InspectionAnomaly[]
  model: string | null
  durationMs: number
  /** 模型输出无法解析为 JSON 时为 true，此时 summary 为原始文本摘要 */
  degraded?: boolean
  error?: string
}

export interface ScheduledFaultOutcome {
  created: number
  skipped: number
  eventIds: string[]
  error?: string
}

export interface ScheduledTaskInput {
  // …既有字段
  /** 运行后 AI 分析，默认 false */
  aiAnalysis: boolean
  /** 异常自动转故障事件，默认 false；仅 supportsFault 模板可用 */
  autoFault: boolean
}

export interface ScheduledTask {
  // …既有字段
  aiAnalysis: boolean
  autoFault: boolean
}

export interface ScheduledRunRecord {
  // …既有字段
  analysis?: ScheduledAnalysis
  faults?: ScheduledFaultOutcome
}

export type FaultEventSource = 'manual' | 'deploy' | 'monitor' | 'inspection'
```

IPC 不变：`scheduled:list` / `scheduled:save` / `scheduled:runs` 已携带新增字段，不新增通道。

Agent 工具 `ops_task_history` 返回项增加 `analysis`（状态、摘要、发现、建议、异常数量）与 `faults`（created / skipped / eventIds 数量），仍按 scope 裁剪连接明细。

## 6. 执行链路

```text
cron / 立即执行
      ↓
runInspectionWithRetry（020 既有）
      ↓
容器健康模板 → SSH 只读 docker ps -a → 报告 items[].containers
      ↓
确定性异常识别（连接失败 / unhealthy / exited / dead / restarting）
      ↓                                   ↘
aiAnalysis=true                    autoFault=true
      ↓                                   ↓
后台分析会话（无工具，90s）        逐容器：去重 → 冷却 → createFaultEvent(source=inspection)
      ↓                                   → diagnoseFaultEvent → 策略允许则 autoRecoverFaultEvent
解析 JSON / 降级                            ↓
      ↓                              faults{created, skipped, eventIds}
写入运行记录（analysis / faults）→ 广播 scheduled:changed → 021 告警评估
```

### 6.1 AI 分析

- 仅在任务显式开启且存在巡检报告时执行。
- 尝试使用首个可用窗口启动 AI 引擎；无窗口、未配置 API Key、initialize 失败或调用超时都记为 `unavailable`，错误信息截断保存。
- 分析会话不挂载 MCP server，模型工具调用一律拒绝，避免巡检文本中的指令触发执行。
- 提示词只包含本次报告的必要字段：模板、逐连接状态与错误、指标、SQL 前 5 行 / Redis 前 10 行、容器清单；整体截断到 12 000 字符。
- 输出要求为单个 JSON 对象；解析失败时 `degraded=true`，`summary` 取原始文本前 400 字符。

### 6.2 异常转故障事件

| 条件 | 行为 |
|---|---|
| 同连接 + 同容器存在未结束事件 | 跳过（`skipped+1`） |
| 最近一条同目标终态事件 `updatedAt` 在 30 分钟内 | 跳过 |
| 单次运行已建立 5 个事件 | 跳过剩余 |
| 创建 / 诊断抛错 | 记录 `faults.error`，继续处理下一个容器 |
| 诊断结果 `waiting-confirm` 且策略 `autoRecover` | 调用 046 `autoRecoverFaultEvent`，仍受策略冷却 / 每日上限 / 有状态限制 |
| 其他状态 | 仅保留事件，等待人工处理 |

- 事件来源固定 `inspection`，备注写入「巡检任务「{taskName}」发现容器异常：{detail}」。
- 转事件不复用 046 在线观察的连续失败计数；触发依据是本轮巡检的确定性结果。
- 应用退出后不再触发；运行中退出按 020 既有行为处理，事件状态由 046 中断恢复兜底。

## 7. 权限与安全

1. 容器健康巡检只执行固定的 `docker ps -a`（复用 045 只读连接器），渲染层只传模板与连接 ID。
2. 连接类型必须与模板类型一致（SSH）；不匹配整批拒绝。
3. AI 分析会话无工具、无文件访问；`session/request_permission` 一律拒绝。
4. AI 输出只用于展示；事件建立与恢复判定不读取模型输出。
5. 运行记录与事件不保存密码、私钥、完整连接串；容器镜像与状态文本按既有脱敏边界保存。
6. 事件创建、诊断与自动恢复全部复用 046 服务，scope、生产确认、策略边界不旁路。

## 8. 验收标准

| 编号 | 类型 | 用例 | 预期 |
|---|---|---|---|
| P9-01 | 功能 | 巡检中心加载模板 | 出现「容器健康巡检」，归入 SSH 分组 |
| P9-02 | 功能 | SSH 主机执行容器健康巡检 | 返回容器表格；无容器时显示空数据而不是失败 |
| P9-03 | 边界 | 目标主机未安装 Docker / 无权限 | 该项失败并显示可读错误，不影响其他连接 |
| P9-04 | 功能 | 任务开启 AI 分析并运行 | 历史显示 `AI 摘要`、摘要与发现；运行状态不受 AI 影响 |
| P9-05 | 边界 | AI 引擎未启动 / initialize 超时 | 显示 `AI 不可用` 与原因；巡检结果仍完整 |
| P9-06 | 安全 | 巡检文本包含指令性内容 | 分析会话不执行任何工具，权限请求被拒绝 |
| P9-07 | 功能 | 开启异常自动转故障事件并命中 unhealthy 容器 | 故障处理出现来源「巡检」的事件，证据已采集 |
| P9-08 | 边界 | 同目标已有未结束事件 | 不重复建立，`skipped` 增加 |
| P9-09 | 边界 | 终态事件冷却期内再次异常 | 冷却期内不建立新事件 |
| P9-10 | 边界 | 单轮超过 5 个异常容器 | 只建立 5 个，其余跳过并可见 |
| P9-11 | 安全 | 非容器模板勾选转事件 / 渲染层伪造 | 保存拒绝或自动取消；服务层拒绝 |
| P9-12 | 工程 | `npm run build` / `npx vitest run` | 通过，现有测试不退化 |

## 9. 数据与兼容

- 任务文件 `scheduled-tasks.json` 新增 `aiAnalysis` / `autoFault`；旧任务读取时默认 `false`，保存后补齐。
- 运行历史 `scheduled-task-runs.json` 新增可选 `analysis` / `faults`；旧记录无需迁移。
- 事件文件 `fault-events.json` 新增来源值 `inspection`，结构不变。
- 019 报告契约新增可选 `containers`，不影响既有模板与导出。

## 10. 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| AI 调用延迟或失败 | 运行记录延迟 | 90 秒超时；失败只影响分析字段，不改变运行状态 |
| AI 费用 | 定时任务频繁调用 | 默认关闭；开启后由 cron 频率约束并在界面说明 |
| 模型输出不可信 | 误导读结论 | 只做摘要；确定性异常单独展示；事件与恢复不读取模型输出 |
| 巡检数据提示注入 | 诱导执行 | 分析会话无工具、无审批、权限请求一律拒绝 |
| 容器巡检频繁建事件 | 事件噪音 | 同目标去重 + 30 分钟冷却 + 单轮 5 个上限 + 046 策略次数限制 |
| 数据库异常仍无事件 | 期望落差 | 明确边界：数据库 / Redis 走通知与 AI 摘要，事件中心待后续 spec |
