# 104 Agent 任务计划与 ReAct 进度验收

## 2026-12-20 补验 A10

随后在 106 首批回归中补验已审批但仅收到只读查询结果、SSH 脚本核验失败两种情况。任务服务共 19 项通过。ACP 当前按同一轮审批和写工具回执数量检查缺失，尚未逐笔绑定并发回执。当前轮失败即保留待核对事项，即使后续独立工具成功也不会自动清除。

原复现用例中，主机指标工具返回连接失败，ACP 正常结束会话却将步骤和任务置为成功。现按会话事件、审批、步骤和部署结果判定，失败或待核对项保留在结果中。普通对话不再创建虚构工具证据。旧记录不回填。后续独立查询成功不会抹掉本轮已发生的失败。

在 0665e80 的工作区使用已有依赖，复用下方验证命令，输出目录改为 `node_modules/.cache/opswharf-104a/build`。类型检查、隔离构建、181 文件 1,470 项非集成测试通过，其中任务服务 18 项。navigation、sftp-graphical、alert-trace、deployment-preview、agent-task-progress、workflow、inspection-plan 七项 Electron 隔离走查通过。导航和 SFTP 按当前可访问名称定位，追溯等待加载完毕。未修改原页面，未连接真实模型或主机。下方为历史记录。

2026-12-19 · [规格](spec.md) · [计划](plan.md) · [任务](tasks.md)

## 结论

统一 Agent 任务模型、本地 SQLite 仓储、Plan 校验/版本/哈希、Internal ReAct 运行时、写步骤审批闸门、现有 ACP Agent 适配器、`agentTask:*` IPC 与 AI 面板任务进度卡片已落地；类型检查、隔离构建、全量非集成测试与 104 冒烟走查通过。未引入拓扑 B 能力与第三方依赖。

## 实现

- `shared/contracts/agent-task.ts`、`shared/api.ts`、`shared/contracts/desktop.ts`
  - 新增任务/计划/步骤/事件/预算/审批/IPC 类型；`AgentTaskDetail.plan` 允许为 `null`（尚未生成计划）；`DesktopApi.agentTask` 白名单方法。
- `main/models/agent-task.repository.ts`
  - `node:sqlite`（`userData/agent-tasks-v1.sqlite`，WAL + NORMAL + 复用连接）：`agent_tasks` / `agent_plan_versions` / `agent_plan_steps` / `agent_task_events`；任务/计划/步骤/事件持久化、计划版本递增、事件 `seq` 唯一递增、`afterSeq` 查询、任务裁剪（最近 200）与单任务事件上限 1000；非法任务/步骤状态转移抛 `AgentTaskError`。
- `main/ai/agent-task/plan.ts`
  - `validatePlan` 校验空步骤、超 12 步、空字段、笼统预期结果、依赖引用/环、未注册工具引用、风险与审批一致性；`computePlanHash` 覆盖任务、版本、步骤结构与范围目标（忽略状态/尝试/证据等运行期字段）；`diffPlans` 输出新增/删除/修改步骤。
- `main/ai/agent-task/runtime.ts`
  - Internal ReAct 运行时：Plan（非法输出修复一次）→ 选择可执行步骤 → Reason → Act → Observe → Reflect → Finalize；预算（步数/模型调用/工具调用/重规划/单步超时/任务超时）、重复工具调用检测、证据判定（无成功工具结果不能 `done`）；重试、重规划（新版本计划）、人工接管、取消；步骤超时中止；模型/事件文本统一 `maskSensitive` + 截断。
- `main/services/agent-task.service.ts`
  - 任务查询/入参校验、事件广播与脱敏；运行时持久化/审批端口；写步骤审批绑定 `planHash`、生产二次确认、60 秒超时、计划变更失效；取消/重试/人工接管；现有 ACP 会话适配器写入入口（任务/计划、思考摘要、工具调用与真实结果证据、审批事件、成功/失败/取消收敛）。
- `main/controllers/agent-task.controller.ts`、`main/index.ts`、`preload/index.ts`
  - 注册 `agentTask:list/get/events/cancel/approve/retryStep/takeover`，preload 暴露 `window.api.agentTask` 与 `onEvent`（`agentTask:event`）。
- `main/ai/engine.ts`、`shared/contracts/ai.ts`、`shared/contracts/desktop.ts`
  - 适配器钩子：Agent prompt 创建 `driver='acp'` 任务与单步计划，并通过 `AiPromptResult.taskId` 返回任务编号；思考片段摘要化、工具调用标题事件、MCP 工具真实结果/错误写入 `tool_result` 与证据引用；审批请求/允许/拒绝/超时记录；任务取消同步中断会话并收敛状态；适配器异常只告警不阻断对话。
- `renderer/src/stores/agent-task.store.ts`、`stores/ai.store.ts`、`components/ai/AgentTaskProgress.tsx`、`components/ai/AiMessage.tsx`、`components/ai/AiPanel.tsx`
  - 任务 store：按任务编号隔离视图，组件挂载时 `ensure(taskId)` 加载详情与全量事件；实时事件仅更新已挂载任务，重复忽略、序号缺口按 `afterSeq` 补齐；取消/审批/重试/接管/折叠/步骤展开均按任务编号隔离，错误保留不被后台刷新清除。
  - 消息绑定：助手回复在 `ai.prompt` 返回任务编号后绑定 `taskId` 并随消息历史持久化；`AiMessage` 在该助手消息容器内部渲染进度块，位于工具调用/思考过程/正文之前，历史轮次保留各自进度块。
  - 进度块（对齐参考图）：圆角卡片内为“状态图标 + 还剩 N 步/终态摘要”与收起方块按钮；干净步骤列表（勾选/加载/空心/失败/审批/阻塞图标，当前步骤弱化加载，无默认展开详情）；卡片下方“智能体任务进度”标题与“实时展示多步骤进度与完成状态。”副标题；点击步骤展开详情（说明、预期结果、状态、耗时、尝试次数、依赖、摘要、错误、证据/产物、事件时间线、审批卡片与生产确认、重试入口）；运行中保留取消操作与错误/未决提示；高风险写操作由审批弹窗展示操作详情（见下方 2026-12-24 交互调整）。
- `scripts/smoke-agent-task-progress.cjs`
  - mock IPC 走查（真实发送消息走 `ai:prompt` 返回任务编号）：三轮消息各自绑定 `t1/t2/t3` 进度块；校验进度块位于对应助手回复容器内且排在工具调用之前；剩余步骤与折叠/展开、步骤详情、序号跳跃按 `afterSeq` 补齐、步骤失败与重规划新版本、成功收敛、审批拒绝、取消任务。

## 验证

在 `apps/desktop` 使用本地依赖，隔离构建输出为 `node_modules/.cache/opswharf-104/build`。

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npx electron-vite build --outDir "G:\agent运维工具\apps\desktop\node_modules\.cache\opswharf-104\build"` | 通过（main/preload/renderer） |
| `npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3` | 181 个文件、1,461 项全部通过 |
| 新增定向单测 | plan 5 项、repository 5 项、runtime 11 项、service 10 项、renderer store（任务视图 4 项 + 消息绑定 1 项），全部通过 |
| `electron scripts/smoke-agent-task-progress.cjs <104 build>` | 通过：单轮回复内进度块（每轮独立绑定）、工具调用前顺序、折叠、步骤详情、断线补齐、重规划、审批拒绝、取消 |
| `electron scripts/smoke-deployment-preview.cjs <104 build>` | 通过：匹配字段、旧预览失效、编辑、双击与断连 |
| `electron scripts/smoke-navigation.cjs <104 build>` | 未通过（既有问题）：断言 `document.body.innerText.includes("上下文 7%")` 失败；当前界面源码中已无该文案，与 101/102 报告记录的并发渲染改动导致的既有失败一致，非本次改动引入 |

## 未覆盖与说明

- 内部运行时的真实模型端口与真实工具端口未接入生产入口：104 仅定义端口接口并由服务提供持久化/审批端口，运行时循环由假模型/假工具覆盖；真实模型适配留待后续部署类 spec 装配。
- 现有 ACP 适配器钩子通过服务单测模拟 ACP 事件流验证（任务、思考、工具证据、审批、结束/取消收敛），未连接真实模型做端到端对话走查。
- 多个窗口并发广播与跨重启 UI 恢复通过仓储/仓储单测与 store 事件补齐测试覆盖，未做多窗口实机走查。
- 主进程、preload、渲染层均有改动，需重启 `npm run dev` 生效。
- 回退：移除新增契约/仓储/运行时/服务/控制器/组件与 `engine.ts` 适配器钩子，删除 `agent-tasks-v1.sqlite` 与 `specs/104-agent-task-react-ui/` 即可恢复到 103 基线；不影响既有功能数据。

## 交互调整（2026-12-24）

- 任务进度卡片移除常驻“人工接管”按钮，运行中仅保留“取消”；`agentTask:takeover` 接口与运行时在失败/中断/结果不明时自动收敛的 `manual_takeover` 状态保留。
- 高风险写操作统一通过审批弹窗展示：操作标题、目标环境与风险等级、“本次将执行的操作”详情（影响范围、计划/参数、脚本或差异）、任务与计划引用，以及“仅批准并执行本次操作 / 拒绝 / 退回修改”；生产或高风险需勾选二次确认，60 秒超时自动拒绝。所有 22 处 MCP 写工具审批请求均传入操作详情。
- 验证：`npm run typecheck` 通过；`agent-task.test.ts`、`agent-task.service.test.ts`、`adaptive-engine.test.ts` 共 64 项通过；隔离构建与 `electron scripts/smoke-agent-task-progress.cjs <build>` 通过（PASS 104 与 PASS 116：审批弹窗、生产二次确认、取消、单次消费与退回修改）。
