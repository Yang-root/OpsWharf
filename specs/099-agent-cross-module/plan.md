# 099 实施计划

1. 新增 `main/ai/cross-module.ts`：纯函数 `analyzeAgentIntent` 与 `buildAgentTaskContract`，负责任务域（巡检计划/发布/事件/交接/检查/通用）、权限模式（只读/草稿/变更）、只读锁定、混合资源、续查/历史引用、外部交付渠道识别，并生成结构化「本轮任务执行约定」提示块与只读拒绝原因。
2. 将分类偏保守化：疑问/排查/分析默认只读；明确命令、定时巡检、草稿提交才进入变更；「只分析/先别改/不要重启/不要部署」等直接锁定只读。
3. 集成 Agent 引擎：`engine.ts` 每次 prompt 校验 scope 后构建任务契约，注入提示词；任务状态保存契约；`OpsToolOptions` 增加 `taskWriteBlock`，`guardedWrite` 在作用域与业务 handler 之前拒绝只读/草稿写工具并写 `approval: denied` 审计，不发起审批；变更模式继续走原 scope、审批与生产确认。
4. 新增测试：
   - `cross-module.test.ts` 覆盖三条自然语言流程、模式边界、混合资源、外发交付、历史续查、空范围与事件引用提示。
   - `mcp/task-restriction.test.ts` 遍历全部 `write=true` 工具，验证限制开启时全部拒绝且 `requestApproval` 不被调用、审计记录完整；验证非写工具不受该限制误伤（通过类型/清单断言）。
5. 运行 `npm run typecheck`、隔离 `electron-vite build`、全量非集成测试、`smoke-deployment-preview`、`smoke-workflow`、`smoke-navigation`。
6. 归档 `test-report.md`，勾选 tasks，更新规格验收索引、架构调整方案与 261218 推进记录，标注下一步 100 与未执行项。
