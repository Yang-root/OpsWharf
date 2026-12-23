# 104 任务清单

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 共享契约 `shared/contracts/agent-task.ts` 并导出 | 类型覆盖任务/计划/步骤/事件/预算/审批/IPC 输入与事件推送；API 与 preload 类型同步 | 完成 |
| T2 | `agent-task` 仓储（`node:sqlite`） | 重启后可查询任务/计划版本/步骤/事件；事件 `seq` 递增且唯一；`afterSeq` 补齐；非法状态转移被拒绝；保留上限裁剪生效 | 完成 |
| T3 | Plan 生成校验、版本管理与 `planHash` | 拒绝空步骤、超 12 步、依赖环、未知依赖、未知工具引用；变更生成新版本并保留旧版本；`planHash` 随版本/步骤结构/范围变化 | 完成 |
| T4 | Internal ReAct 运行时基础循环 | 只读工具按 Reason→Act→Observe→Reflect 逐步执行；无工具证据不得 `done`；重试、重规划、循环检测、预算/超时停止可用；取消后不再调度 | 完成 |
| T5 | 写步骤审批闸门 | 写/高危步骤进入 `awaiting_approval`；批准前重算 `planHash`；拒绝/超时/失效不执行写工具且依赖步骤 `blocked`；生产确认由主进程校验 | 完成 |
| T6 | 任务 Service / Controller / preload / 事件广播 | `agentTask:list/get/events/cancel/approve/retryStep/takeover` 入参校验与返回正确；`agentTask:event` 推送脱敏增量；非法入参/未知任务/过期审批返回可读错误 | 完成 |
| T7 | ACP Agent 适配器 | 现有 Agent 会话创建 `driver='acp'` 任务并映射思考摘要、工具事件与真实结果证据、审批、结束/错误/取消；既有 `ai:*` 行为与测试不回归 | 完成 |
| T8 | Renderer 任务 store 与 `AgentTaskProgress` UI | 卡片展示剩余步骤、当前步骤、各状态与折叠；步骤详情完整；审批卡片可操作；断线/重启按 `afterSeq` 补齐；加载/空态/错误/取消/人工接管态齐全 | 完成 |
| T9 | 单测与 `smoke-agent-task-progress.cjs` | 单测覆盖正常与负向路径；冒烟脚本覆盖成功、失败重规划、审批拒绝、取消、断线恢复并通过 | 完成 |
| T10 | 验收归档 | `npm run typecheck`、隔离构建、全量非集成测试通过；写 `test-report.md`；更新 `规格验收索引.md` 与 `架构调整方案.md` | 完成 |
| T11 | A10 证据核对与脚本适配 | 工具失败、未授权和未完成待办保留未解决事项，脚本按当前界面回归 | 完成 |
