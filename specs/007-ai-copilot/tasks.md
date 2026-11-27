# 007 任务清单

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 契约扩展 | `shared/api.ts` 增加 `AiMode`、`AiWorkspaceContext`、`AiCopilotInput`，`AiStartResult` 与 `AiEvent` 更新，preload/controller 暴露 `ai.copilot` | 完成 |
| T2 | 脱敏模块 | `main/ai/mask.ts` 覆盖密码字段、凭据 URL、手机号、身份证、私钥、Bearer，单测通过 | 完成（7 项用例） |
| T3 | Copilot Prompt | `main/ai/copilot-prompt.ts` 组装连接元数据 + SQL + 选区 + 错误，单段截断 4000 字符，不读 secrets | 完成（4 项用例） |
| T4 | 双会话引擎 | `engine.ts` 创建 Agent（带 MCP）与 Copilot（空 MCP）两个会话；事件带 mode；关闭时都释放；同会话并发 prompt 拒绝 | 完成（ACP 冒烟通过） |
| T5 | 编辑器选区 | `SqlTab.selection` + `SqlEditor` 选区上报；Copilot 发送时读取 | 完成 |
| T6 | Store 重构 | `ai.store` 按模式隔离消息/流式状态，done 时提取 SQL 建议，支持放弃/停止后不生成建议 | 完成 |
| T7 | Copilot UI | 建议卡片、diff、应用/放弃、目标 Tab 校验、模式空态与错误提示 | 完成（待视觉走查） |
| T8 | 验证 | typecheck / test / build 通过；真实 Key 下手工验收生成、diff、应用、放弃、脱敏 | 进行中（自动通过，人工待验收） |

## 验证记录

- `npm run typecheck`：通过。
- `npm test`：52 passed / 15 skipped；新增 `mask.test.ts`、`copilot-prompt.test.ts`、`sql-suggestion.test.ts`。
- `npm run build`：通过。
- DSH ACP 冒烟（复制真实 `DSH_HOME`）：同一进程创建 Copilot（`mcpServers: []`）与 Agent（HTTP MCP）两个会话成功；`session/list` 可用。
- 已知环境限制：同时运行两个应用实例会争用同一 `DSH_HOME`，后启动实例的 DSH 退出；验收前需关闭旧实例。
- 真实模型调用与 UI 交互待配置 Key 后手工验收。
