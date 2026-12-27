# 104 实施计划

## 现有实现核对（复用 / 缺口）

**可复用**：

- `main/ai/engine.ts`：ACP 会话、`ai:event` 推送、`approvals` 审批挂起、MCP 工具包装、scope 校验、任务约定、取消。
- `main/ai/acp-client.ts`：JSON-RPC/NDJSON ACP 客户端。
- `main/ai/mcp/registry.ts` / `tools/*`：已注册 `ops_*` 工具、读写分级与 `guarded` / `guardedWrite` 包装。
- `main/ai/policy.ts`、`task-scope.ts`、`scope.ts`、`audit.ts`、`mask.ts`：策略、范围、审计、脱敏。
- `main/models/incident.repository.ts`：`node:sqlite`（`DatabaseSync` + `BEGIN IMMEDIATE` + 建表）现有写法。
- `shared/contracts/ai.ts`、`shared/api.ts`、`preload/index.ts`、`preload/index.d.ts`：契约与白名单 IPC 模式。
- `renderer/stores/ai.store.ts`、`components/ai/AiPanel.tsx`、`AgentToolCalls.tsx`：AI 面板消息流、审批卡片样式与事件订阅。

**缺口**：

- 无任务 / 计划版本 / 步骤 / 追加式事件模型与本地仓储。
- 无 Plan JSON 校验、版本管理与 `planHash`。
- 无 Internal ReAct 运行时循环、预算/循环检测、证据判定。
- 无审批与 `planHash` 绑定、任务级取消/重试/人工接管。
- 无任务级进度卡片、步骤详情与断线补齐。

## 技术方案与取舍

1. **仓储**：使用 `node:sqlite`（与 `incident.repository.ts` 一致），每个操作一次短事务（`BEGIN IMMEDIATE`）后关闭连接，避免长连接并发锁；表结构与上限见 spec 数据模型。任务状态转移与事件 `seq` 在事务内校验并递增。
2. **契约先行**：先新增 `shared/contracts/agent-task.ts` 并在 `shared/api.ts` 导出，再实现 Model/Service/Controller。
3. **Plan 校验纯函数化**：`main/ai/agent-task/plan.ts` 提供 `validatePlan`、`planHash`、`diffPlan`（版本对比）；允许工具清单元数据由调用方传入（来源 `EXPECTED_TOOL_ORDER` + 工具 write 标记），避免把业务服务依赖带入纯函数。
4. **Internal ReAct 运行时**：`main/ai/agent-task/runtime.ts` 以依赖注入方式接收模型端口（`plan` / `decide` / `reflect`）、工具端口（执行 + 元数据）、审批端口、时钟与事件回调；不直接依赖 Electron，便于假模型/假工具单测。工具与审批端口的真实装配由任务服务提供（`createRuntimeStore` / `createApprovalPort`）；真实模型端口留待后续部署类 spec 接入时按同一接口实现，104 以假模型覆盖循环、审批、重规划、取消与预算边界。
5. **模型端口**：104 仅定义端口接口并用假模型测试，不新增 HTTP 模型客户端，也不改动 DSH 子进程与密钥注入路径；结构化输出的严格 JSON 校验与最多一次修复由计划校验/假模型用例覆盖。
6. **ACP 适配器**：在 `engine.ts` 的 `prompt` 受理、工具调用/工具结果、审批请求、`done`/`error`/`cancel` 节点通知任务服务；创建 `driver='acp'` 任务与单步计划，真实工具结果作为证据写入步骤摘要与事件；不改变现有会话与 `ai:event` 行为。外部任务不支持单步重试（返回可读拒绝），取消沿用 `ai:cancel` 并同步任务状态。
7. **Service / Controller**：`main/services/agent-task.service.ts` 统一编排创建、计划版本、状态转移、事件追加与广播（向所有未销毁窗口发送 `agentTask:event`）、取消/审批/重试/接管；`main/controllers/agent-task.controller.ts` 校验入参并注册到 `main/index.ts`。
8. **preload**：`window.api.agentTask.{list,get,events,cancel,approve,retryStep,takeover,onEvent}` 白名单；不暴露 channel 与底层对象。
9. **Renderer**：新增 `stores/agent-task.store.ts` 管理当前任务、加载/错误态、事件增量应用与 `afterSeq` 补齐；新增 `components/ai/AgentTaskProgress.tsx` 并在 `AiPanel.tsx` Agent 模式消息流顶部渲染。复用现有按钮、卡片、状态色与审批样式，不新增设计体系。
10. **审批**：任务内审批复用 `AiApprovalRequest` 形状并附加 `taskId/stepId/planHash/approvalId`；批准前重算 `planHash` 并校验有效期与生产确认；拒绝/超时/失效后不执行写工具，依赖步骤 `blocked`。ACP 任务沿用现有 `ai:approval` 卡片，同时在任务事件中记录审批结果。
11. **取舍**：保留现有 DSH ACP Agent 作为 104 的对话执行主链路，仅通过适配器接入统一任务模型，避免影响现有全部工具链；Internal ReAct 运行时作为主进程内运行时底座，先以注入端口 + 单测交付，后续部署类 spec 直接复用。

## 文件影响清单

| 文件 | 变更 |
|---|---|
| `apps/desktop/src/shared/contracts/agent-task.ts` | 新增任务/计划/步骤/事件/预算/审批与 IPC 类型 |
| `apps/desktop/src/shared/api.ts` | 导出 `agent-task` 契约 |
| `apps/desktop/src/main/models/agent-task.repository.ts` | 新增 `node:sqlite` 仓储与状态转移校验 |
| `apps/desktop/src/main/ai/agent-task/plan.ts` | 新增 Plan 校验、版本对比与 `planHash` |
| `apps/desktop/src/main/ai/agent-task/runtime.ts` | 新增 Internal ReAct 运行时与模型/工具/审批端口接口 |
| `apps/desktop/src/main/services/agent-task.service.ts` | 新增任务编排、事件广播、审批/取消/重试/接管、ACP 适配器写入与运行时端口实现 |
| `apps/desktop/src/main/controllers/agent-task.controller.ts` | 新增 IPC 入口与入参校验 |
| `apps/desktop/src/main/index.ts` | 注册任务控制器 |
| `apps/desktop/src/main/ai/engine.ts` | 接入 ACP 适配器钩子（任务创建、工具、审批、结束/取消） |
| `apps/desktop/src/preload/index.ts` | 暴露 `agentTask` 白名单方法与事件订阅 |
| `apps/desktop/src/shared/contracts/desktop.ts` | `DesktopApi` 增加 `agentTask`，`ai.prompt` 返回 `AiPromptResult` |
| `apps/desktop/src/shared/contracts/ai.ts` | 新增 `AiPromptResult`（含任务编号 `taskId`） |
| `apps/desktop/src/renderer/src/stores/agent-task.store.ts` | 新增按任务编号隔离的任务视图、实时事件增量应用与 `afterSeq` 补齐 |
| `apps/desktop/src/renderer/src/stores/ai.store.ts` | 助手回复绑定 `taskId` 并随消息历史持久化 |
| `apps/desktop/src/renderer/src/components/ai/AgentTaskProgress.tsx` | 单轮回复流内的任务进度块：卡片步骤列表、折叠、步骤详情、参考图副标题与操作 |
| `apps/desktop/src/renderer/src/components/ai/AiMessage.tsx` | 助手消息容器内渲染对应任务进度块（工具调用/思考过程与正文之前） |
| `apps/desktop/scripts/smoke-agent-task-progress.cjs` | 新增桌面走查脚本 |
| `apps/desktop/src/main/ai/agent-task/plan.test.ts` | Plan 校验、哈希与版本对比单测 |
| `apps/desktop/src/main/models/agent-task.repository.test.ts` | 仓储持久化、状态转移、事件序号/上限与裁剪单测 |
| `apps/desktop/src/main/ai/agent-task/runtime.test.ts` | 运行时多步、审批、重试、重规划、取消、预算/超时单测 |
| `apps/desktop/src/main/services/agent-task.service.test.ts` | 服务入参、ACP 适配器、审批集成、取消、重试单测 |
| `apps/desktop/src/renderer/src/stores/agent-task.test.ts` | Store 事件应用与补齐测试 |

## 实施步骤

1. 写共享契约 `agent-task.ts`，同步 `api.ts`、`desktop.ts`、preload 类型声明。
2. 实现仓储与迁移建表、状态转移校验、事件 `seq` 与保留裁剪；补仓储单测。
3. 实现 Plan 校验、版本管理、`planHash` 与 diff；补纯函数单测。
4. 实现 Internal ReAct 运行时与模型/工具/审批端口；用假模型/假工具覆盖成功、失败重规划、审批拒绝/失效、取消、预算/循环停止、人工接管。
5. 实现 `AgentTaskService` 与 Controller，注册 IPC 与事件广播；补服务与控制器入参单测。
6. 在 `engine.ts` 接入 ACP 适配器，映射任务生命周期、工具事件与审批；确保现有测试与行为不变。
7. preload 暴露白名单方法；实现 renderer store 与 `AgentTaskProgress` 组件，接入 `AiPanel`。
8. 编写 `smoke-agent-task-progress.cjs`（mock IPC 覆盖多步进度、折叠、步骤详情、审批拒绝/失效、取消、错误、断线补齐）。
9. 运行 `npm run typecheck`、隔离构建（`opswharf-104/build`）、全量非集成测试；补 `test-report.md`，更新 `规格验收索引.md` 与 `架构调整方案.md`。

## 测试与验证方案

- **Plan 单测**：合法计划、超过 12 步、空步骤/空字段、依赖环、未知依赖、未知工具引用、`approvalRequired` 与风险不一致、`planHash` 稳定性与变化、版本 `+1` 与旧版本保留。
- **仓储单测**：重启后查询（新建仓储实例重读同一 SQLite 文件）、非法状态转移拒绝、事件 `seq` 递增与唯一、`afterSeq` 补齐、任务上限裁剪、事件上限保护。
- **运行时单测（假模型/假工具）**：多步只读成功；无工具证据拒绝 `done`；工具失败重试与重规划（版本递增、范围不可扩大）；写步骤审批批准/拒绝/超时/`planHash` 变化；循环检测与预算停止；取消后不再调度；人工接管；任务超时。
- **服务/控制器单测**：非法入参、未知任务、过期/非法审批、仅内部任务可重试、任务并发与状态校验、广播 payload 脱敏。
- **适配器单测**：模拟 ACP 事件流验证任务创建、工具事件/证据、审批事件、结束/错误/取消状态收敛。
- **Renderer store 单测**：事件增量应用、重复/乱序事件幂等、`afterSeq` 补齐、加载/错误态。
- **冒烟脚本**：Electron 启动、mock `agentTask:*` IPC，走查卡片渲染、折叠/展开、步骤详情、审批拒绝、取消、错误态与断线补齐。
- **回归**：全量非集成测试通过；关键旧 smoke（如 `smoke-navigation`、`smoke-deployment-preview`）无新增回归。

## 风险与回退

- **回归风险**：改动 `engine.ts` 适配器可能影响现有 Agent 事件；适配器钩子全部包裹异常捕获，任务记录失败不影响对话主流程；任何映射异常只记录任务错误事件。
- **SQLite 锁竞争**：沿用短事务 `BEGIN IMMEDIATE` + 关闭连接，失败重试一次；写事件失败不阻断对话，记录为内存错误。
- **结构化输出不稳定**：真实模型端口严格 JSON 校验，失败最多修复一次，仍失败则任务失败并保留证据，不写入半成品计划。
- **回退**：撤回新增模块与 `engine.ts` 钩子，删除 `agent-tasks-v1.sqlite` 与 `specs/104-agent-task-react-ui/` 即恢复到 103 基线；不影响既有功能数据。

## 已确认取舍（2026-12-19）

1. 104 保留现有 ACP Agent 作为对话主链路，通过适配器接入统一任务/事件/进度卡片，不直接切换 Agent 对话执行路径。
2. 104 仅定义模型端口并以假模型测试覆盖运行时；真实模型端口待后续部署类 spec 接入运行时再实现。
3. 任务保留上限采用最近 200 个任务，单任务事件上限 1000 条。

## 2026-12-20 补充验证

复现了工具失败后正常结束会话仍报告成功。保留 ACP 入口，按本轮持久化回执、审批事件和当前步骤逐项判定。清单变化不能抹去失败，只有明确成功的工具回执能验证执行步骤。补测失败、拒绝、缺失证据与正常对话，并按现有控件更新三个走查脚本。
