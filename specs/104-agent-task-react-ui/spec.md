# 104 Agent 任务计划与 ReAct 进度

2026-12-19 · 依据 [261219 新功能开发计划](../261219新功能开发计划.md) 阶段 0/1（T104-1～T104-7）与 [开发规范](../开发规范.md)。本期仅拓扑 A（本地主进程直连），不涉及远程执行器与分布式任务账本。

## 背景与目标

- 现有 `engine.ts` 通过 DSH ACP 会话执行 Agent 工具调用，界面只显示消息、思考片段与工具调用条目；缺少任务级计划、步骤状态机、追加式事件日志、审批绑定与断点恢复。
- 目标：建立 OpsWharf 本地任务运行时底座（任务 / 计划版本 / 步骤 / 事件 / 预算 / 审批绑定），落地 Internal ReAct 运行时基础循环与现有 ACP Agent 适配器，并在 AI 面板展示 `AgentTaskProgress` 进度卡片与步骤详情，支持取消、重试、人工接管与断线补齐。
- 原则：每一步有证据才算完成；写操作必须审批并与 `planHash` 绑定；不伪进度、不伪成功。

## 范围（做 / 不做）

### 做

1. **共享契约** `src/shared/contracts/agent-task.ts`（经 `src/shared/api.ts` 导出）：任务、计划、步骤、事件、预算、审批与 IPC 输入/推送类型。
2. **本地轻量仓储** `src/main/models/agent-task.repository.ts`（`node:sqlite`，`userData/agent-tasks-v1.sqlite`）：任务、计划版本、步骤、追加式事件（`(task_id, seq)` 唯一）；事务写入；重启后可查询并按序号补齐事件。
3. **Plan 校验与版本管理**：步骤数上限 12、空步骤/空字段拒绝、`dependsOn` 只能引用已存在步骤且无环、`toolHints` 只能引用已注册 `ops_*` 工具、风险与审批字段一致性；计划变更 `version+1` 并记录原因；`planHash` 覆盖版本、步骤结构与任务范围。
4. **Internal ReAct 运行时**：Intake → Plan → 选择可执行步骤 → Reason → Act → Observe → Reflect → Finalize；预算（步数/模型调用/工具调用/重规划/单步超时/任务超时）与死循环检测；无真实工具结果不得标记 `done`；支持重试、重规划、人工接管与取消语义。
5. **写步骤闸门**：`risk` 为 `write`/`high` 或工具为写工具时进入 `awaiting_approval`，生成绑定 `taskId/planId/planHash/stepId` 的审批请求；拒绝、超时（60s）或 `planHash` 变化则不执行，后继依赖步骤转为 `blocked`。
6. **ACP Agent 适配器**：现有 Agent 会话生命周期、思考摘要、工具调用与真实工具结果映射为统一任务、计划、步骤与事件；复用现有 scope、治理策略、审计、记忆与审批链路，不改变现有 Agent 行为。
7. **IPC 与 preload 白名单**：`agentTask:list/get/events/cancel/approve/retryStep/takeover` 与推送 `agentTask:event`；渲染层启动/重连时通过 `events(afterSeq)` 补齐，不依赖内存状态。
8. **Renderer 任务进度卡片与步骤详情**：AI 面板 Agent 模式展示任务进度（剩余步骤、当前步骤、待执行/已完成/失败/等待审批/阻塞/取消，折叠与重规划提示）；步骤详情展示目标、预期结果、耗时、工具摘要、证据引用、错误与操作入口；加载、空态、错误、取消、人工接管、恢复态齐全。
9. **测试与走查**：单测覆盖正常与负向路径；新增 `apps/desktop/scripts/smoke-agent-task-progress.cjs`。

### 不做

- 不实现拓扑 B：远程执行器、常驻 Hub、节点注册心跳、TLS/证书、租约队列、分布式任务账本、`ops_executor_*` / `executor:*`。
- 不实现 106/107/108 的部署、环境初始化、K8s 集群与项目发布能力，不新增部署类工具。
- 不修改 Copilot 边界（不连服务器、不挂工具、不执行）。
- 不替换现有 DSH ACP Agent 对话主链路，不删除或改变既有 `ai:prompt` / `ai:approval` / `ai:cancel` / `ai:event` 行为。
- 不展示或持久化模型隐藏推理全文、原始日志大对象、凭据、私钥、Token、kubeconfig。
- 不新增第三方依赖。

## 用户故事

1. 我在 Agent 模式发起任务后能看到实时任务进度卡片，知道当前步骤、剩余步骤与完成状态。
2. 步骤需要写操作时，我在卡片内看到审批摘要与风险/环境标识，可批准或拒绝；拒绝后后续步骤不会继续。
3. 步骤失败时，我能看到失败原因，并可重试允许的步骤、触发重新规划或人工接管。
4. 应用重启或面板重新打开后，我能看到上次任务的计划、步骤与事件补齐结果，不丢进度。
5. 我取消任务后，后续步骤不再调度，界面明确显示已取消及可能未确定的副作用。

## 界面与交互

- **位置**：AI 面板 Agent 模式**对应单轮助手回复容器内部**，位于用户气泡之后、工具调用/思考过程与最终回复之前；每条助手消息绑定各自任务编号，历史轮次保留各自进度块，不悬在对话头部或跨轮共享。
- **卡片样式（对齐参考图）**：圆角卡片内为“状态图标 + 还剩 N 步 / 终止状态摘要”汇总行与右侧收起方块按钮；下方为干净步骤列表（勾选/加载/空心/失败/审批/阻塞图标 + 步骤标题，当前步骤弱化加载样式）；卡片下方展示“智能体任务进度”标题与“实时展示多步骤进度与完成状态。”副标题。
- **汇总行**：状态图标 + “还剩 N 步”（剩余步骤 = 非 `done/skipped/cancelled` 的步骤数）+ 收起/展开按钮；折叠态保留摘要，出现审批/错误时强制展开。
- **步骤行**：默认不自动展开步骤详情以保持列表简洁；点击步骤展开详情，展示步骤目标、预期结果、状态、耗时、工具调用摘要、证据/产物引用、失败原因、审批卡片、重试入口。
- **任务操作**：运行中可取消任务；展开/收起完整计划；高风险写操作通过审批弹窗展示操作详情并由用户逐次批准或拒绝（生产环境需二次确认，60 秒超时自动拒绝）；任务卡片不提供常驻“人工接管”按钮，人工接管仅作为运行时在失败、审批失效或结果不明时自动收敛的状态。
- **状态规范**：遵循 BoardUI 风格与现有 CSS 变量；状态用图标 + 文案 + 颜色三重表达；日志/错误区域等宽字体、可滚动、可复制；窄屏不溢出。
- **恢复**：任务块按消息绑定的任务编号加载详情与 `events(afterSeq)` 补齐；实时事件只做增量应用，不显示前端假进度。

## 接口契约（IPC / 共享类型 / 工具）

共享类型（`src/shared/contracts/agent-task.ts`）：

- `AgentTaskStatus`：`queued | planning | running | awaiting_approval | paused | succeeded | failed | cancelled | manual_takeover`
- `StepStatus`：`pending | in_progress | awaiting_approval | blocked | done | failed | skipped | cancelled`
- `AgentStepRisk`：`read | write | high`
- `AgentTaskBudget`：`maxSteps/maxModelCalls/maxToolCalls/maxReplans/stepTimeoutMs/taskTimeoutMs` 与已用量
- `AgentTask`、`AgentTaskSummary`、`AgentTaskResult`、`AgentTaskDetail`
- `AgentPlanStep`、`AgentTaskPlan`（含 `version`、`planHash`、`reason`、步骤列表）
- `AgentTaskEventType`：`plan_updated | step_updated | thought_summary | tool_call | tool_result | approval | artifact | finished | error`
- `AgentTaskEvent`、`AgentTaskEventPush`、`AgentTaskApprovalRequest`
- 输入类型：`AgentTaskListInput`、`AgentTaskQueryInput`、`AgentTaskEventsInput`、`AgentTaskCancelInput`、`AgentTaskApproveInput`、`AgentTaskRetryInput`、`AgentTaskTakeoverInput`

IPC（preload 白名单）：

| 通道 | 方向 | 说明 |
|---|---|---|
| `agentTask:list` | Renderer → Main | 最近任务摘要，默认 20、最大 50，脱敏 |
| `agentTask:get` | Renderer → Main | 任务详情（任务 + 当前计划步骤 + 预算） |
| `agentTask:events` | Renderer → Main | 按 `afterSeq` 增量读取事件（断线/重启补齐） |
| `agentTask:cancel` | Renderer → Main | 取消任务，不再调度后续步骤 |
| `agentTask:approve` | Renderer → Main | 处理任务内审批，绑定 `approvalId` 与 `planHash` |
| `agentTask:retryStep` | Renderer → Main | 重试允许的失败步骤 |
| `agentTask:takeover` | Renderer → Main | 人工接管，停止自动调度 |
| `agentTask:event` | Main → Renderer | 事件推送（脱敏增量，带 `taskId` 与 `seq`） |

契约约束：

- Controller 统一校验入参；错误返回可读错误结构（`{ ok:false, error, code? }` 或项目既有错误口径），不向渲染层透传堆栈与凭据。
- 事件在任务内 `seq` 严格递增；推送与 `events(afterSeq)` 补齐幂等。
- 不新增业务写工具；写步骤必须走现有 policy / approval / audit 通路。

## 数据模型

`userData/agent-tasks-v1.sqlite`（`node:sqlite`，单事务读写，启动补建表）：

- `agent_tasks`：`id`、`title`、`goal`、`mode`、`driver`（`internal` / `acp`，内部字段）、`status`、`scope_json`、`plan_version`、`budget_json`、`model_ref`、`role`、`created_at`、`started_at`、`finished_at`、`result_json`。
- `agent_plan_versions`：`id`、`task_id`、`version`、`reason`、`plan_hash`、`data_json`（计划快照，保留历史版本）。
- `agent_plan_steps`：`task_id`、`plan_version`、`step_id`、`index`、`title`、`description`、`status`、`depends_on_json`、`tool_hints_json`、`expected_outcome`、`risk`、`approval_required`、`attempts`、`max_attempts`、`started_at`、`finished_at`、`summary`、`error`、`evidence_refs_json`、`artifact_refs_json`。
- `agent_task_events`：`id`、`task_id`、`step_id`、`seq`、`type`、`payload_json`、`created_at`；唯一索引 `(task_id, seq)`。
- 保留上限：最近 200 个任务，超出时裁剪最旧任务及其计划/步骤/事件；单任务事件上限 1000 条，超出时拒绝追加。
- 状态机：任务 `queued → planning → running ⇄ awaiting_approval → succeeded/failed/cancelled/manual_takeover`；步骤 `pending → in_progress → awaiting_approval → done/failed/skipped/cancelled/blocked`；终态不可再转移。
- 默认预算：最多 12 步、模型调用 24 次、工具调用 30 次、重规划 2 次、单步 120s、任务 15min；上限受控并随任务持久化。

## 权限与安全

- 复用 `task-scope` / `scope` 作用域校验、`policy` 治理策略、`audit` 审计、`requestApproval` 审批与 `maskSensitive` 脱敏；工具读写分级沿用现有工具定义。
- 重规划不能扩大任务范围（连接/事件/角色不变）；范围或连接修订变化时拒绝继续。
- 审批绑定 `planHash`；批准前重新计算，计划/目标/范围变化即失效；生产连接写操作需二次确认，由主进程校验。
- 事件、计划摘要、错误与工具摘要统一脱敏并截断；不持久化模型隐藏推理、原始大日志与凭据。
- 取消后不再调度新步骤；正在执行的写操作如实标记未确定状态，不伪成功。
- 渲染层只通过 preload 白名单调用，不持有凭据、不直连数据库。

## 验收标准（含负向场景）

| 编号 | 验收条件 |
|---|---|
| A1 | 任务/计划版本/步骤/事件持久化后可重启查询；事件按 `seq` 补齐且幂等；非法状态转移被拒绝并记录错误 |
| A2 | 计划校验拒绝空步骤、超过 12 步、依赖环、未知依赖、未知工具引用、非法风险字段；计划变更生成新版本并保留旧版本；`planHash` 随版本/步骤结构/范围变化 |
| A3 | Internal ReAct 运行时按 Reason→Act→Observe→Reflect 逐步执行只读工具；无真实工具结果不得置 `done`；重复工具+参数、超预算、超时自动停止并给出原因 |
| A4 | 写步骤进入 `awaiting_approval`，不自动执行；拒绝、超时、`planHash` 变化后不调用写工具且依赖步骤 `blocked`；生产确认缺失被拒绝 |
| A5 | UI 展示剩余步骤、当前步骤、已完成/待执行/失败/等待审批/阻塞/取消与折叠；步骤详情展示预期结果、工具摘要、证据、错误与操作；折叠态可见审批/错误提示 |
| A6 | 取消后不再调度后续步骤；重试仅重跑允许步骤且受次数/预算限制；人工接管后停止自动调度；重启/重连可补齐事件 |
| A7 | 现有 Agent 会话经适配器创建任务并记录真实工具事件与证据；既有 `ai:*` 行为、审批、范围与审计无回归 |
| A8 | 脱敏与截断生效：事件、详情、摘要不含凭据/私钥/Token/原始大日志；越界与非法入参返回可读错误 |
| A9 | `npm run typecheck`、隔离构建、全量非集成测试通过；新增单测与 `smoke-agent-task-progress.cjs` 覆盖成功、失败重规划、审批拒绝、取消与断线恢复 |
| A10 | ACP 正常结束仅表示会话结束。工具失败、审批拒绝或超时、异常停止、待办缺少执行证据时保留未解决事项，不能因更新清单或结束会话改判成功。纯对话可结束，不生成操作证据。 |

ACP 的 `tool_result` 增加可选 `write` 布尔字段，由主进程根据工具注册信息填写。审批允许后只有写工具回执可计入变更回执数。该检查不替代写工具本身的目标、审批编号、计划哈希和业务结果校验。

## 风险与待定

- **主链路取舍**：计划建议 104 先以 ACP 适配器接入现有 Agent 会话（不回归），Internal ReAct 运行时作为独立运行时由单测与后续部署 spec 使用；若要求 104 直接把 Agent 对话切到内部运行时，范围与回归风险显著增大。
- **外部 ACP 任务粒度**：ACP 会话不预知计划，适配器只映射真实发生的轮次/工具调用与证据，不伪造未来步骤；多步计划展示以内部运行时任务为准。
- **结构化模型输出**：内部运行时的真实模型端口需严格 JSON 校验 + 最多一次修复，非法输出进入失败/重规划，不直接写入状态。
- **并发**：同一时间仅允许一个活动 Agent 任务；新的 Agent 请求在前一任务未结束时沿用现有拦截规则。
