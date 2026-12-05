# 026 任务清单

- [x] T1 spec 与任务清单：`specs/026-subagent-experiment/` 记录范围、限制与验收。
- [x] T2 子代理 patch：新增 `cordis.subagent.patch.yml`，仅启用同进程 spawn 并限制深度 / 并发。
- [x] T3 profile 选择：`profile-patch.ts` + `ensureOpsProfile(subagentEnabled)` + 哈希随开关变化。
- [x] T4 治理策略：`AiGovernancePolicy.subagentEnabled` 默认关闭、解析与审计。
- [x] T5 引擎集成：启动传入开关、工具指纹拼接开关。
- [x] T6 治理浮层：实验开关、风险说明与重启提示。
- [x] T7 单元测试：策略默认值 / 解析、两种 patch 内容、开关切换重写。
- [x] T8 验证与文档：typecheck / test / build，更新 014 与 `docs/开发计划.md`。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：334 passed / 19 skipped（新增 7 条：profile 3、profile-patch 2、governance 2）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] 手工验收 P5.4-49 至 P5.4-56（待测试环境后执行）。
