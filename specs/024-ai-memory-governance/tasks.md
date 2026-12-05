# 024 任务清单

- [x] T1 spec 与任务清单：`specs/024-ai-memory-governance/` 记录范围、契约、规则、安全与验收。
- [x] T2 共享契约：`AiApprovalRisk`、审批请求 / 输入扩展、记忆 / 用量 / 治理类型、`AiEvent.usage`、`DesktopApi.ai` 新方法。
- [x] T3 记忆模型与存储：`memory.model.ts`（规范化、合并淘汰、Agent / Copilot 注入块）与 `memory.store.ts`。
- [x] T4 用量模型：`usage.model.ts` 采样、峰值、百分比、请求 / 工具调用计数。
- [x] T5 治理模型与存储：`governance.model.ts` 默认值与白名单、`governance.store.ts`。
- [x] T6 历史任务：`history-context.ts` scope 过滤与摘要；`ops_task_history` 只读工具。
- [x] T7 引擎集成：记忆记录与注入、Copilot 任务摘要、用量事件、审批风险 / 生产确认、策略与记忆 API。
- [x] T8 IPC 与 preload：`ai:usage`、`ai:memory`、`ai:clearMemory`、`ai:policy`、`ai:setPolicy`。
- [x] T9 渲染层 store：用量 / 治理 / 记忆状态、`usage` 事件、带生产确认的 `respondApproval`。
- [x] T10 面板与治理浮层：上下文占比 chip、治理入口、策略开关、清空记忆、审批风险 / 环境 / 确认勾选。
- [x] T11 单元测试：记忆、用量、治理、历史摘要、风险分级、Copilot Prompt。
- [x] T12 验证与文档：typecheck / test / build 通过，更新 014 路线图与 `docs/开发计划.md`。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：310 passed / 19 skipped（新增 43 条：memory 15、history 10、usage 7、governance 6、risk 3、copilot 2）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] 手工验收 P5.4-28 至 P5.4-38（待测试环境后执行）。
