# 025 任务清单

- [x] T1 spec 与任务清单：`specs/025-ai-collaboration/` 记录协作编排、角色、安全与验收。
- [x] T2 共享契约：`AiExpertRole`、`AiPromptInput.role`。
- [x] T3 协作纯逻辑：`collaboration.model.ts` 任务规范化、并发池、超时、结果汇总。
- [x] T4 协作适配层：`collaboration.ts` 映射只读服务、工作区推送、审计与记忆。
- [x] T5 `ops_collaborate` 工具：参数校验、scope、整体审计、摘要返回。
- [x] T6 专家角色：`roles.ts` 四个角色与 `composeRolePrompt`，engine prompt 拼接。
- [x] T7 渲染层：ai.store 角色状态与持久化、AiPanel 角色选择器、发送传 role。
- [x] T8 单元测试：协作模型与角色提示。
- [x] T9 验证与文档：typecheck / test / build，更新 014 与 `docs/开发计划.md`。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：327 passed / 19 skipped（新增 17 条：collaboration 11、roles 6）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] 手工验收 P5.4-39 至 P5.4-48（待测试环境后执行）。
