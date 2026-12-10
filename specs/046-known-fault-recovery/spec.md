# 046 已知故障处理（健康检查失败的受控恢复）

> 状态：待评审　　spec 编号：046　　对应待办：HEAL-01（最小）、HEAL-02、HEAL-03、HEAL-04、HEAL-05、BASE-04 / BASE-05 / BASE-06（复用）
> 关联：[待开发功能清单](../../docs/运维Agent待开发功能清单.md)（阶段 C）、[022 诊断剧本](../022-ai-diagnosis/spec.md)、[044 受控脚本执行](../044-controlled-script-execution/spec.md)、[045 Docker Compose 受控部署](../045-docker-compose-deploy/spec.md)、[019 巡检](../019-ops-inspection/spec.md)、[021 告警通知](../021-alerts-notifications/spec.md)

## 背景与目标

044 提供了受控脚本执行，045 提供了 Docker Compose 部署与健康验证，022 提供了只读诊断剧本与确定性结论。但三者之间还缺一条闭环：**发现异常后，谁来判断、谁来授权、执行什么恢复、如何证明已恢复、失败如何转人工**。

当前缺口：

- 045 健康检查失败只把部署标记为 `failed`，没有后续处理入口；值班人员仍需人工判断并去终端敲 `docker restart`。
- 022 诊断只能采集证据，不能沉淀为「故障事件」，也没有时间线与后续动作。
- 没有修复授权等级：无法区分「只诊断」「每次确认」「预授权一次重启」「停止转人工」。
- 没有「执行成功 ≠ 服务恢复」的强制验证；重启命令返回 0 常被误认为已修复。
- 没有去重与冷却：同一条告警反复触发时，容易重复重启。

目标：在应用在线的前提下，交付 **健康检查失败的已知故障处理闭环**——建立事件 → 证据采集 → 确定性判定 → 授权（逐次确认 / 预授权）→ 至多一次重启 → 观察验证 → 恢复或转人工。

首期只处理 **SSH 主机上的无状态 Docker 容器**，恢复动作只允许 `restart`，不承诺数据库修复、数据回滚与无人值守。

## 首期决策

| 决策点 | 结论 |
|---|---|
| 目标资源 | SSH 连接上的 Docker 容器；首期只处理无状态服务，不处理数据库 / 有状态中间件 |
| 触发来源 | ① 手动发起（故障处理视图 / 容器行 / 部署失败详情）；② 容器健康观察任务连续失败（应用在线时运行） |
| 健康信号 | 容器 healthcheck 状态；无 healthcheck 时可选 HTTP 探针；两者都没有则不允许启用自动观察 |
| 证据采集 | 复用 022 的主机指标与日志步骤，加容器状态 / 重启次数 / 退出码 / 日志尾部与近期部署记录 |
| 修复动作 | 仅 `restart`，复用 045 容器动作通道与对象复核 |
| 授权等级 | L1 只诊断；L2 每次确认；L3 预授权自动重启一次；L4 停止转人工 |
| 自动修复边界 | 仅限策略中逐个声明的容器；单事件最多 1 次；冷却 10 分钟；24 小时最多 3 次（硬上限 10） |
| 生产环境 | 启用策略与手动修复都必须输入连接名；生产默认关闭自动修复 |
| 验证 | 重启后按观察窗口轮询健康；只有窗口内通过才记 `recovered` |
| 在线条件 | 应用在线时执行；应用退出后观察任务与自动恢复停止，事件保留为中断态，不自动续跑 |
| 通知 | 首期只写站内事件与时间线，不接入外部通知渠道 |

## 范围

**做**

- 新增「故障处理」视图：事件列表、事件详情、策略管理。
- 故障事件来源：手动创建；从 045 部署健康失败详情发起；按策略运行的容器健康观察。
- 健康观察：按连接 + 容器配置间隔（≥30 秒）、连续失败阈值（默认 3），连续失败后建立**一个**事件；同目标事件未结束时不再新建。
- 证据采集（HEAL-02 最小）：容器状态、重启次数、退出码、最近 200 行日志、主机指标、磁盘可用空间、同项目近期部署记录；可选运行 022 `host-resource` 剧本。
- 确定性判定：把证据整理为「已确认事实 / 推测原因 / 待验证项」，并给出分级发现；采集失败或权限不足必须显式标记，不当作正常。
- 授权与恢复（HEAL-03 最小）：
  - L1：仅诊断，不执行任何变更。
  - L2：生成 60 秒恢复预览，用户确认后执行一次 `restart`。
  - L3：策略启用且命中条件时自动执行一次 `restart`，不弹审批，但写完整审计。
  - L4：证据不足、超出策略、验证失败或次数达上限时停止并转人工。
- 验证与转人工（HEAL-04 最小）：记录基线 → 执行 → 观察窗口轮询 → 结果分为 `recovered` / `not-recovered` / `uncertain` / `stopped`；失败时提供事件时间线、已执行动作、验证结果与建议下一步。
- 步骤时间线：建立事件 → 采集证据 → 判定 → 授权 → 恢复 → 验证 → 结果，逐步记录状态、时间与摘要。
- 持久化：`fault-events.json` 最多 200 条；`fault-policies.json` 保存策略与当日计数；重启后把执行中事件标为 `interrupted`，不自动续跑。
- 审计：来源 `fault`，记录连接、事件、策略、预览哈希、审批、动作、验证结果与转人工原因；不记录凭据、完整日志与连接密码。
- Agent 工具：只读 `ops_fault_list` / `ops_fault_detail`；执行类 `ops_fault_recover`，强制 `ask` 并展示证据摘要与恢复动作。

**不做**

- 不做数据库 / Redis / 中间件自动修复，不做数据迁移、对象删除与通用回滚。
- 不做 Kubernetes、MinIO、云资源故障处理（后续 spec）。
- 不做无健康信号的「凭感觉重启」；无 healthcheck 且未配置 HTTP 探针的容器不允许自动观察。
- 不做多主机批量修复、跨环境编排与定时批量巡检。
- 不做外部告警平台接入、短信 / 邮件 / IM 通知（HEAL-01 完整联动依赖 BASE-07）。
- 不做应用退出后的后台常驻执行与事件触发。
- 不做 `stop` / `start` / `rm` / `compose down` / 镜像与卷操作；恢复动作白名单只有 `restart`。
- 不承诺识别所有有状态容器；首期以「显式声明 + 挂载启发式告警」控制风险，最终由审批人判断。

## 用户故事

1. 作为值班人员，我在「故障处理」视图看到一条「d3-ui-walk / app 连续 3 次健康检查失败」的事件，详情里能看到容器退出码、最近日志、主机磁盘与内存、近 30 分钟部署记录。
2. 作为值班人员，我点击「生成恢复方案」，预览显示目标连接、环境、容器完整 ID、动作 `restart`、冷却与次数余量、60 秒有效期；确认后看到执行与验证时间线。
3. 作为负责人，我为测试连接的指定容器启用预授权：连续 3 次失败、冷却 10 分钟、每天最多 3 次；触发后自动重启一次，验证通过才标记已恢复，失败则停止并提示接管。
4. 作为安全审查者，我能确认：证据采集失败不会被当作正常；预授权只作用于声明过的容器；重启前会重新核对容器 ID 与名称；生产环境必须输入连接名；审计能还原每次动作的策略与结果。
5. 作为发布人，045 部署健康检查失败后，我可以从部署详情直接发起故障处理，事件自动带上连接与应用信息。
6. 作为 Agent 用户，我可以让 Agent 查询故障事件与证据；要求执行恢复时必须经过审批弹层，不能绕过策略与 scope。

## 界面与交互

左侧图标栏新增「故障处理」入口（ShieldAlert 图标），与巡检、定时任务、告警、诊断同级。

| 区域 | 内容 |
|---|---|
| 事件列表 | 状态、严重级别、目标（连接 / 容器）、来源（手动 / 部署 / 观察）、建立时间、最近更新；按连接与状态筛选 |
| 事件详情 | 顶部结论与状态；证据时间线；「已确认 / 推测 / 待验证」三栏；恢复方案与操作区；验证进度；转人工说明 |
| 恢复预览 | 目标连接与环境、容器名与完整 ID、动作 `restart`、策略冷却与当日次数、过期时间、证据摘要 |
| 策略管理 | 按连接启用健康观察；逐个选择容器；失败阈值、观察间隔、观察窗口；是否预授权自动重启；冷却与每日上限 |
| 入口 | 容器行「发起故障处理」；部署失败详情「发起故障处理」 |

交互要求：

- 事件状态机：`open → diagnosing → waiting-confirm → recovering → verifying → recovered / failed / stopped / interrupted`；终态不可再次执行。
- 证据步骤失败（权限不足、命令超时、连接断开）显示为失败并计入「证据缺口」，不显示为正常。
- 预授权自动恢复不弹审批，但详情必须显示「由策略自动执行」与策略 ID；手动恢复必须弹预览。
- 生产连接：保存策略与手动恢复都要输入连接名；输入不符或取消不发请求。
- 验证阶段显示剩余窗口、轮询次数与最近一次探测结果；窗口结束未通过显示「未恢复」，不允许把命令成功当成功。
- 同一目标存在未结束事件时，新的失败只更新原事件，不重复建立。
- 应用重启后，执行中的事件显示「已中断」，可重新发起诊断或转人工，不自动续跑。
- 有命名卷 / 绑定挂载或疑似有状态镜像的容器，预览中显示高风险提示；此类容器禁止启用预授权自动恢复。

## 接口契约

`shared/api.ts`：

```ts
export type FaultEventSource = 'manual' | 'deploy' | 'monitor'

export type FaultEventStatus =
  | 'open'
  | 'diagnosing'
  | 'waiting-confirm'
  | 'recovering'
  | 'verifying'
  | 'recovered'
  | 'failed'
  | 'stopped'
  | 'interrupted'

export type FaultSeverity = 'info' | 'warning' | 'critical'

export type FaultEvidenceStatus = 'ok' | 'failed' | 'denied' | 'skipped'

export interface FaultEvidenceItem {
  id: string
  title: string
  source: 'docker' | 'ssh-metrics' | 'ssh-log' | 'deploy' | 'diagnosis'
  status: FaultEvidenceStatus
  collectedAt: string | null
  summary: string
  /** 采集失败原因；status=ok 时为空 */
  error?: string
  /** 结构化片段：容器状态、指标、日志尾部等，统一截断 */
  detail?: string
}

export interface FaultFinding {
  id: string
  severity: FaultSeverity
  kind: 'confirmed' | 'suspected' | 'pending'
  title: string
  detail: string
  evidenceIds: string[]
}

export interface FaultTimelineStep {
  id: string
  label: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
  startedAt: string | null
  finishedAt: string | null
  detail: string
}

export interface FaultRecoveryPlan {
  action: 'restart'
  containerId: string
  containerName: string
  /** 策略自动执行时为 policyId；手动确认为空 */
  policyId: string | null
  attempt: number
  /** 当日剩余可执行次数 */
  remainingToday: number
  cooldownUntil: string | null
  warnings: string[]
}

export interface FaultRecoveryPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  eventId: string
  plan: FaultRecoveryPlan
  evidenceHash: string
}

export type FaultVerificationResult = 'recovered' | 'not-recovered' | 'uncertain' | 'stopped'

export interface FaultVerification {
  windowMs: number
  intervalMs: number
  attempts: number
  lastProbeAt: string | null
  result: FaultVerificationResult | null
  detail: string
}

export interface FaultEventSummary {
  id: string
  connectionId: string
  connectionName: string
  env: Environment
  source: FaultEventSource
  status: FaultEventStatus
  severity: FaultSeverity
  title: string
  targetContainerId: string
  targetContainerName: string
  project: string
  policyId: string | null
  createdAt: string
  updatedAt: string
}

export interface FaultEventDetail extends FaultEventSummary {
  conclusion: string
  evidence: FaultEvidenceItem[]
  findings: FaultFinding[]
  timeline: FaultTimelineStep[]
  plan: FaultRecoveryPlan | null
  verification: FaultVerification
  approvalId: string | null
  /** 转人工原因与建议 */
  handover: string | null
  /** 策略自动执行的说明 */
  autoRecovered: boolean
}

export interface FaultEventQueryInput {
  connectionId?: string
  status?: FaultEventStatus
  limit?: number
}

export interface FaultCreateInput {
  connectionId: string
  containerId: string
  source: FaultEventSource
  note?: string
}

export interface FaultDiagnoseInput {
  eventId: string
  /** 可选：叠加运行 022 的 host-resource 剧本 */
  runDiagnosisPlaybook?: boolean
}

export interface FaultRecoverInput {
  eventId: string
  previewId?: string
  approvalId?: string
  confirmedName?: string
  /** 手动执行时为 true；策略自动执行由主进程内部置为 false */
  requireConfirm: boolean
}

export interface FaultPolicyHealth {
  type: 'compose' | 'http'
  url?: string
  intervalSec: number
  failureThreshold: number
  windowSec: number
  pollSec: number
}

export interface FaultPolicyTarget {
  containerId: string
  containerName: string
}

export interface FaultPolicy {
  id: string
  connectionId: string
  connectionName: string
  env: Environment
  enabled: boolean
  targets: FaultPolicyTarget[]
  health: FaultPolicyHealth
  autoRecover: boolean
  cooldownMin: number
  maxPerDay: number
  /** 生产连接启用自动恢复时的确认记录；不保存连接名文本 */
  prodAutoConfirmedAt: string | null
  lastTriggeredAt: string | null
  usedToday: number
  updatedAt: string
}

export interface FaultPolicyInput {
  id?: string
  connectionId: string
  enabled: boolean
  targets: FaultPolicyTarget[]
  health: FaultPolicyHealth
  autoRecover: boolean
  cooldownMin: number
  maxPerDay: number
  /** 生产环境保存策略时必须提供连接名 */
  confirmedName?: string
}

export interface FaultEventPush {
  eventId: string
  type: 'update'
  event?: FaultEventSummary
}
```

新增 IPC：

```ts
'fault:listEvents'    : (input?: FaultEventQueryInput) => Promise<FaultEventSummary[]>
'fault:detail'        : (eventId: string) => Promise<FaultEventDetail>
'fault:create'        : (input: FaultCreateInput) => Promise<FaultEventDetail>
'fault:diagnose'      : (input: FaultDiagnoseInput) => Promise<FaultEventDetail>
'fault:prepareRecover': (input: { eventId: string }) => Promise<FaultRecoveryPreview>
'fault:executeRecover': (input: FaultRecoverInput) => Promise<{ ok: boolean; message: string }>
'fault:stop'          : (input: { eventId: string; reason: string }) => Promise<void>
'fault:listPolicies'  : () => Promise<FaultPolicy[]>
'fault:savePolicy'    : (input: FaultPolicyInput) => Promise<FaultPolicy>
'fault:removePolicy'  : (policyId: string) => Promise<void>
```

推送事件新增 `fault:event`（`FaultEventPush`）。

Agent 工具：

```ts
ops_fault_list    // 只读：按连接 / 状态列事件摘要
ops_fault_detail  // 只读：事件证据、发现、时间线与计划
ops_fault_recover // execute：restart，强制 ask；自动策略不经过此工具
```

执行类工具复用现有 ACP 审批弹层，审批详情展示目标连接与环境、容器完整 ID、动作、证据摘要、冷却与次数余量；scope 外、预览过期、哈希不一致、事件终态一律拒绝。

## 执行链路

```text
健康观察任务（应用在线） / 手动发起 / 部署失败
      ↓
连续失败达阈值 → 建立或更新故障事件（同目标未结束事件去重）
      ↓
诊断：容器状态 + 重启次数 + 退出码 + 日志尾部 + 主机指标 + 磁盘 + 近期部署
      ↓
确定性判定：已确认事实 / 推测原因 / 待验证项；采集失败显式标记
      ↓
授权：L1 只诊断 │ L2 生成恢复预览等确认 │ L3 策略允许则自动 │ L4 停止转人工
      ↓
恢复：重新核对容器 ID / 名称 / 状态 → docker restart（仅一次）
      ↓
验证：观察窗口内轮询容器健康或 HTTP 探针
      ↓
recovered / not-recovered / uncertain / stopped → 时间线、审计、转人工说明
```

## 数据模型

| 文件（userData） | 内容 | 上限 |
|---|---|---|
| `fault-events.json` | 事件摘要、证据摘要、发现、时间线、恢复计划、验证结果、审计关联 | 200 条，超出滚动删除最旧终态事件 |
| `fault-policies.json` | 按连接的观察策略、目标容器、预授权、冷却与当日计数 | 每连接 1 条；目标容器最多 20 个 |

约束：

- 事件与策略都通过 `models/json-file.ts` 原子写。
- 日志证据只保留尾部 8 KB；不持久化完整容器日志与凭据。
- 预授权剩余次数按自然日统计，跨天重置；应用重启后保留计数。
- 事件不保存连接密码、私钥、环境变量值；恢复动作只保存容器 ID / 名称与动作类型。
- 启动时把 `diagnosing` / `waiting-confirm` / `recovering` / `verifying` 改为 `interrupted`，不自动续跑。
- 事件与 045 部署记录通过 `deployId` 关联（可选字段），不复制部署全文。

## 权限与安全

- **Fail closed**：scope 外、非 SSH、容器不在策略目标内、无健康信号、事件终态、预览过期、哈希不一致、冷却中、次数达上限——一律不执行。
- **动作白名单**：恢复只允许 `restart`；`stop` / `start` / `rm` / `compose down` / 镜像与卷操作永久拒绝，服务层入口统一校验。
- **对象复核**：每次重启前重新读取容器列表，确认 ID、名称与项目未变化；变化则终止并转人工。
- **预授权边界**：仅限策略逐个声明的容器；单事件最多 1 次；冷却默认 10 分钟；24 小时最多 3 次（硬上限 10）；生产连接默认关闭，启用需输入连接名。
- **有状态保护**：存在命名卷 / 绑定挂载或疑似数据库镜像时，预览显示高风险警告，并禁止启用预授权自动恢复。
- **证据诚实**：采集失败、权限不足、超时都记录为 `failed` / `denied`，不参与「健康」判断；证据不足时不自动修复。
- **生产确认**：复用 009 / 044 的 `requiresProdConfirm` 规则，保存策略与手动恢复都必须输入连接名。
- **审计**：来源 `fault`，记录连接、事件、策略、预览哈希、审批、动作、验证结果与转人工原因；不记录凭据与完整日志。
- **在线条件**：观察任务仅在应用运行时生效；退出后停止，不宣称无人值守。

## 验收标准

**正向**

| 编号 | 场景 | 预期 |
|---|---|---|
| P1 | 手动对运行中容器发起故障处理 | 事件建立，证据包含容器状态、日志尾部、主机指标与磁盘，时间线完整 |
| P2 | 生成恢复预览并确认 | 预览含连接、环境、容器完整 ID、`restart`、冷却与次数余量；确认后执行一次并进入验证 |
| P3 | 验证通过 | 观察窗口内健康通过，状态 `recovered`，文案为「已恢复」而非「重启成功」 |
| P4 | 观察任务连续失败 3 次 | 建立一个事件；后续失败只更新原事件，不重复建立 |
| P5 | 预授权策略命中 | 自动重启一次，详情标明「由策略自动执行」，审计含策略 ID |
| P6 | 045 部署健康失败发起 | 事件带连接与应用信息，证据包含近期部署记录 |
| P7 | 生产连接手动恢复 | 未输入连接名不能确认；输入正确后才执行 |
| P8 | 生产连接保存自动策略 | 未输入连接名不能保存；保存后不存储连接名文本 |
| P9 | 采集失败 | 证据标为失败 / 权限不足，不显示为正常，且不触发自动恢复 |
| P10 | 事件时间线 | 每一步含来源、时间、状态与摘要，可追溯到证据 |
| P11 | Agent 查询与恢复 | 列表 / 详情只读直接返回；恢复弹审批，批准后执行 |
| P12 | 应用重启 | 执行中事件变为 `interrupted`，不自动续跑，可重新诊断或转人工 |

**拒绝**

| 编号 | 场景 | 预期 |
|---|---|---|
| R1 | scope 外连接或非 SSH 连接 | 拒绝并给出可读原因，不建立事件 |
| R2 | 无 healthcheck 且未配置 HTTP 探针 | 不允许启用自动观察；手动诊断仍可执行 |
| R3 | 策略目标外的容器 | 拒绝恢复与自动执行 |
| R4 | 冷却中或当日次数达上限 | 拒绝自动执行，提示剩余时间或次数 |
| R5 | 同一事件重复执行恢复 | 拒绝；终态事件不可再执行 |
| R6 | 预览过期、证据哈希不一致或事件被并发修改 | 拒绝，提示重新生成预览 |
| R7 | 容器 ID / 名称在预览后变化 | 终止恢复，转人工 |
| R8 | 尝试 `stop` / `start` / `rm` / `compose down` | 服务层直接拒绝，不进入审批 |
| R9 | 有状态容器启用预授权 | 拒绝；手动恢复需显式确认高风险提示 |
| R10 | Agent scope 外、审批拒绝或超时 | 不执行，审计记录 denied |
| R11 | 验证窗口结束仍未通过 | 状态 `failed`，不重试，提示转人工 |
| R12 | 应用退出时自动恢复执行中 | 状态 `interrupted`，不宣称已恢复 |

**回归**

- 044 脚本执行与审批、045 Docker 部署与健康检查不退化。
- 022 诊断剧本、019 巡检、021 告警用例不退化。
- `npm run typecheck` / `build` / `test` 全绿；D3 真机用例通过。

## 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 重启无法修复根因 | 反复故障 | 首期只承诺「一次重启 + 验证」；失败即转人工，不循环 |
| 有状态容器被误判 | 数据风险 | 显式声明 + 挂载 / 镜像启发式警告；预授权禁止；审批人最终判断 |
| 健康信号与业务不一致 | 误判恢复 | 明确健康检查只覆盖容器 / HTTP；业务验证后续由 OPS-11 扩展 |
| 观察任务与应用生命周期绑定 | 应用退出漏检 | 明示在线条件；后续由 BASE-07 常驻执行补齐 |
| 证据采集权限不足 | 误判正常 | 采集失败显式标记，证据不足不自动修复 |
| 重启后容器未就绪 | 验证误判失败 | 观察窗口与轮询间隔可配；窗口结束仍失败则转人工 |
| 事件与部署记录关联缺失 | 追溯不完整 | `deployId` 可选关联；无关联时在证据中说明来源为手动 |
| Agent 获得恢复能力 | 误操作 | 强制 ask、scope、策略与冷却校验、审计；自动策略不经过 Agent 工具 |

**待定**

1. 是否支持 systemd 服务作为恢复目标？首期只做 Docker 容器，服务管理在 INF-01 单独立项。
2. 是否接入 021 的外部通知渠道？首期站内事件，HEAL-01 完整联动依赖 BASE-07 后再评估。
3. 是否允许 `start` 恢复「反复退出」容器？首期只 `restart`，避免与人工停服冲突。
4. 观察任务是否复用 020 定时任务执行器？实现时评估，接口不变。
5. 是否需要事件导出 / 复盘报告？复用 OPS-15 的后续增量，不在本 spec 内。
