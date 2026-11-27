# 007 技术方案

## 分层

| 层 | 文件 | 职责 |
|---|---|---|
| Engine | `main/ai/engine.ts` | 双会话管理、sessionId→mode 映射、Prompt 并发保护、事件附带 mode |
| Prompt | `main/ai/copilot.ts` | 读取连接元数据、组装 Copilot Prompt、截断上下文 |
| Security | `main/ai/mask.ts` | 脱敏规则纯函数 |
| Controller | `main/controllers/ai.controller.ts` | 注册 `ai:copilot` |
| Shared | `src/shared/api.ts` | `AiMode`、`AiWorkspaceContext`、`AiCopilotInput`、事件 mode |
| Preload | `src/preload/index.ts` | 暴露 `ai.copilot` |
| View | `renderer/src/stores/ai.store.ts` | 按模式隔离消息/流式状态、建议提取 |
| View | `renderer/src/lib/sql-suggestion.ts` | SQL 代码块提取、行级 diff 纯函数 |
| View | `renderer/src/components/ai/AiPanel.tsx` | 建议卡片、应用/放弃、上下文采集 |
| View | `renderer/src/stores/workspace.store.ts` | SQL Tab 增加选中片段 |
| View | `renderer/src/components/workspace/SqlEditor.tsx` | 选区变化上报 |

## 关键决策

1. **双 ACP 会话而不是双进程**：DSH ACP 支持一个连接多会话；Copilot 会话 `mcpServers: []`，天然无工具。共用子进程降低内存与启动成本。
2. **上下文由主进程组装**：渲染层只传连接 ID、SQL、选区、错误；主进程读取连接元数据并脱敏，避免渲染层接触凭据，也避免渲染层自行拼 Prompt 造成规则漂移。
3. **建议解析放在渲染层**：流式消息已在渲染层聚合，`done` 时从最后一条助手消息提取最后一个 `sql` 代码块，无需新增 IPC。
4. **应用只写编辑器**：`workspace.store.updateSql` 是唯一动作，不调用 `query.run`，确保 Copilot 永不执行。
5. **模式事件显式标记**：主进程维护 `sessionId → mode`，事件带 `mode`，避免两个会话的 delta 交错时串台。
6. **选中片段按 Tab 保存**：`SqlTab.selection` 由 CodeMirror 选区变化更新，发送时读取；不引入全局编辑器状态。
7. **脱敏宁可过度**：SQL 字面量中的手机号/身份证也会被替换；这是发送出境前的最后一道过滤。

## 变更点

- `AiStartResult` 增加 `copilotSessionId`，`ai:start` 同时创建两个会话。
- `AiEvent` 的 delta / thought / tool / done 增加必填 `mode`；error 增加可选 `mode`。
- `AiEngine.stop()` 关闭两个会话。
- `AiEngine.prompt()` 增加按会话的并发保护。
- `AiPanel` 按 `aiMode` 读取对应消息与流式状态；Copilot 发送时携带当前 SQL Tab 上下文。
- `SqlTab` 增加 `selection` 字段，`SqlEditor` 上报选区。

## 风险

- `session/new` 空 MCP 数组的兼容性需在真实 DSH 上验证。
- 两个会话共用同一个模型与 persona，Prompt 需要足够明确，否则 Copilot 可能输出与工具相关的表述。
- diff 采用行级 LCS，长文本限制 200 行展示，避免渲染卡顿。
- 重名代码块提取规则固定为「最后一个 ```sql」，不做自然语言意图判断。
