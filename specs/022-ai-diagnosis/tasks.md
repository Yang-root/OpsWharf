# 022 任务清单

- [x] T1 spec 与任务清单：`specs/022-ai-diagnosis/` 记录范围、剧本、契约与验收。
- [x] T2 共享契约：诊断剧本 / 步骤 / 证据 / 发现 / 报告类型，`DesktopApi.diagnosis`，`AiWorkspaceAction.diagnosis`。
- [x] T3 剧本定义：3 个固定剧本、SSH / SQL 步骤、按方言区分的固定只读 SQL。
- [x] T4 纯逻辑层：日志匹配、步骤信号提取、阈值规则、发现排序与结论生成。
- [x] T5 SSH 日志：连接器固定日志命令与 `readSshLogTail`，服务层 `readConnectionLogTail`（超时、截断）。
- [x] T6 诊断服务：连接校验、串行执行、步骤审计、报告构造与 scope。
- [x] T7 IPC 与 preload：`diagnosis:playbooks` / `diagnosis:run`，主进程控制器注册。
- [x] T8 Agent 集成：`ops_run_diagnosis` 只读工具、scope 校验、报告推送工作区。
- [x] T9 渲染层 store：剧本加载、运行状态、报告应用与重置。
- [x] T10 诊断视图：剧本与目标选择、结论 / 发现 / 步骤时间线 / 证据展开。
- [x] T11 AI 解读：Prompt 组装（限量、不可信数据提示）、切换 Agent 并发送。
- [x] T12 导航接入：IconRail、App 视图、命令面板入口。
- [x] T13 单元测试：规则判定、信号、结论、剧本完整性、SQL 只读守卫、Prompt 限量与注入提示。
- [x] T14 验证与文档：typecheck / test / build 通过，更新路线图与开发计划状态。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：244 passed / 19 skipped（新增 diagnosis.model 21 条、diagnosis-templates 7 条、diagnosis-prompt 4 条）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] 真实环境手工验收（P5.4-01 至 P5.4-13，待测试环境后执行）。
