# 008 技术方案

## 分层

| 层 | 文件 | 职责 |
|---|---|---|
| Scope | `main/ai/scope.ts` | 作用域规范化与校验 |
| Policy | `main/ai/policy.ts` | 权限请求 → allow / ask / deny |
| Audit | `main/ai/audit.ts` | JSONL 追加与脱敏摘要 |
| Session | `main/ai/session-store.ts` | 会话 ID 持久化与校验 |
| MCP | `main/ai/mcp/tools.ts` | 工具作用域校验与审计包装 |
| Engine | `main/ai/engine.ts` | 作用域传递、权限请求、审批等待、会话恢复 |
| Controller | `main/controllers/ai.controller.ts` | `ai:approval` |
| Shared | `src/shared/api.ts` | 作用域、审批类型与事件 |
| Preload | `src/preload/index.ts` | `ai.approval` |
| View | `renderer/src/stores/ai.store.ts` | 审批状态、历史持久化 |
| View | `renderer/src/components/ai/AiPanel.tsx` | 作用域提示、审批条 |

## 关键决策

1. **作用域在工具执行层校验**：渲染层传 ID，引擎保存当前 prompt 的作用域，MCP handler 在解析连接前检查；不依赖提示词。
2. **按 prompt 设置作用域**：一个 Agent 会话可以连续服务不同 Tab；每次 prompt 前覆盖作用域，prompt 期间保持不变。
3. **权限策略纯函数**：策略与 ACP 协议解耦，便于单测；DSH 实际请求只做映射。
4. **审批事件异步应答**：`handleRequest` 返回 Promise，AcpClient 已支持；超时 60s 拒绝，避免挂死。
5. **审计包装在 MCP 层**：UI、Agent 共用同一工具出口，审计不会漏；参数先脱敏再落盘。
6. **会话恢复优先于新建**：读取持久化 ID → `session/resume`（Agent 带 MCP，Copilot 空 MCP）→ 失败则 `session/new`，最后写回。
7. **界面历史单独持久化**：DSH resume 不回放旧更新，因此渲染层用 localStorage 恢复可见消息；两边职责分离。
8. **历史裁剪**：每模式 60 条、单条 20000 字符，避免 localStorage 超限。

## 变更点

- `AiPromptInput.scopeConnectionIds?: string[]`。
- `AiEvent` 增加 `approval`。
- `createOpsTools({ scope, audit })` 签名变化。
- `AiEngine.handleRequest` 改为异步，权限请求可等待界面。
- 引擎 start 增加 resume 流程与 `ai-sessions.json` 读写。
- `ai.store` 增加 `approval`、`approvals` 历史持久化。

## 风险

- `session/resume` 的 cwd 校验严格；失败回退必须在同一次 start 内完成并清理失败会话。
- 审批 UI 在 P3 无真实触发路径，需靠单测保证策略；P4 接入写工具后补端到端。
- 审计文件无轮转，长期使用体积增长；P4 导出时一并处理。
