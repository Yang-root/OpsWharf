# 008 任务清单

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 契约扩展 | `AiPromptInput` 增加作用域；新增审批类型、事件、`ai:approval` IPC 与 preload | 完成 |
| T2 | 作用域模块 | `main/ai/scope.ts` 规范化与校验，单测通过 | 完成（4 项用例） |
| T3 | 工具治理 | `createOpsTools` 支持作用域过滤/拒绝与审计包装；所有工具调用落审计 | 完成 |
| T4 | 权限策略 | `main/ai/policy.ts` 输出 allow/ask/deny 与 option 选择，单测覆盖 | 完成（6 项用例） |
| T5 | 引擎审批与会话恢复 | 权限请求异步应答、60s 超时；`session/resume` 优先，失败新建；会话 ID 持久化 | 完成（resume 冒烟通过） |
| T6 | 界面 | 作用域提示、Agent 传递 scope、审批条、历史 localStorage 恢复 | 完成（待手工验收） |
| T7 | 审计 | `ai-audit.jsonl` 追加，参数脱敏截断；写失败不阻断 | 完成（3 项用例） |
| T8 | 验证 | typecheck / test / build；DSH resume 冒烟；P3 手工用例 | 进行中（自动通过，人工待验收） |

## 验证记录

- `npm run typecheck`：通过。
- `npm test`：69 passed / 15 skipped。
- `npm run build`：通过。
- DSH ACP 冒烟：Agent + Copilot 双会话创建成功；关闭后新进程 `session/resume` 两个会话均成功。
- 已知环境限制：同时运行两个应用实例会争用同一 `DSH_HOME`，验收前需关闭旧实例。
- 作用域、审计、审批、历史恢复的真实交互待手工验收。
