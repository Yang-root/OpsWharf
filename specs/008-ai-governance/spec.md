# 008 AI Agent 治理（scope、审批、审计、会话恢复）

## 背景与目标

P3 收尾项。006 让 Agent 能调只读工具，007 补齐 Copilot；本 spec 给 Agent 加上可验证的权限边界与运行记录：

- 每次提问可声明连接作用域，作用域外的连接在工具执行前直接拒绝；
- ACP 权限请求按 allow / ask / deny 策略处理，ask 走界面审批，无人处理时拒绝；
- 所有 `ops_*` 工具调用写入本地审计日志；
- 重启应用后可恢复 DSH 会话，并保留界面历史。

## 范围

**做**

- `ai:prompt` 增加 `scopeConnectionIds`；MCP 工具执行前校验连接作用域
- `ops_list_connections` 按作用域过滤；作用域外请求返回明确拒绝原因
- AI 面板展示当前 Agent 作用域（当前连接 / 全部连接）
- 权限策略：只读类 allow，变更类 ask，未知类 deny；`session/request_permission` 按策略应答
- 审批事件与 `ai:approval` IPC；界面展示审批条，超时 60s 自动拒绝
- 审计：`userData/ai-audit.jsonl`，记录工具名、连接 ID、参数摘要、状态、耗时、审批结果
- 会话恢复：`userData/ai-sessions.json` 保存 Agent / Copilot 会话 ID 与 cwd，启动时 `session/resume`，失败回退新建
- 界面历史：渲染层 localStorage 保存每个模式最近 60 条消息，重启后恢复
- 单测覆盖策略、作用域、审计脱敏、持久化解析

**不做**

- 写操作工具（写 SQL、Redis 写、SFTP）→ P4
- 审计导出 UI、按时间筛选 → P4
- 多会话列表、会话切换、删除
- 团队共享作用域或远程策略下发

## 用户故事

1. 作为运维，我从 `web-01` 的 SSH Tab 发起排障，Agent 只能访问 `web-01`；要求它查另一台机器会被拒绝并说明原因。
2. 作为运维，我不在具体 Tab 时，Agent 明确显示「全部连接」，可以列出所有连接。
3. 作为安全负责人，我能看到每次 AI 工具调用的审计记录，且记录中不含密码。
4. 作为运维，我重启应用后，AI 面板仍能看到上次对话，并且 Agent 记得上一轮的结论。
5. 作为运维，遇到需要变更的权限请求时，我能选择允许或拒绝；不处理时自动拒绝。

## 界面与交互

- AI 面板输入区上方显示作用域：`作用域：当前连接 mysql-prod` 或 `作用域：全部连接`。
- 审批条：`{工具标题}` + 允许一次 / 拒绝；60s 倒计时后自动拒绝并提示。
- 审批条不阻塞消息列表；结果以一条系统文案追加到当前模式消息。
- 重启后消息按模式恢复；引擎状态为 `starting` 时输入框禁用。

## 接口契约

| 通道 | 方向 | 参数 | 返回 |
|---|---|---|---|
| `ai:prompt` | invoke | `{ sessionId, text, scopeConnectionIds?: string[] }` | `{ accepted: true }` |
| `ai:approval` | invoke | `{ id: string, optionId: string \| null }` | `void` |
| `ai:event` | 主进程 → 渲染 | 新增 `approval` 事件 | — |

```ts
export interface AiApprovalOption {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

export interface AiApprovalRequest {
  id: string
  title: string
  kind: string
  options: AiApprovalOption[]
}

export interface AiApprovalInput {
  id: string
  optionId: string | null
}

export type AiEvent =
  | ...
  | { type: 'approval'; mode: AiMode; sessionId: string; request: AiApprovalRequest }
```

- `scopeConnectionIds`：不传 = 不限制；空数组 = 禁止所有连接工具。
- 审批 `optionId: null` 等同拒绝；未知/过期 id 返回可读错误。
- 审批超时 60s，按拒绝处理。

## 数据模型

- `userData/ai-sessions.json`：`{ version: 1, cwd, agentSessionId, copilotSessionId, updatedAt }`
- `userData/ai-audit.jsonl`：每行一条
  `{ at, source: 'agent', tool, connectionId?, status, durationMs, args?, error? }`
- `localStorage['ops.ai.history.v1']`：`{ version: 1, copilot: AiMessage[], agent: AiMessage[] }`，每模式最多 60 条。

## 权限与安全

1. 作用域校验在 MCP handler 内执行，先于任何连接解析；拒绝信息不回传凭据。
2. 策略默认拒绝：只有 `kind` 为 read / search / fetch / think 或工具名以 `ops_` 开头的只读调用自动允许；edit / delete / execute / move 进入 ask；其余 deny。
3. ask 无界面响应或超时一律拒绝。
4. 审计参数统一 `maskSensitive` 并截断 1000 字符；不记录工具返回内容。
5. 审计写入失败不阻断工具调用，但错误写入 stderr 缓冲。
6. 会话恢复只恢复本机 DSH 会话；cwd 不一致时放弃恢复，避免跨工作区上下文串用。

## 验收标准

- [x] `npm run typecheck`、`npm test`、`npm run build` 通过
- [ ] 当前 Tab 作用域下，`ops_list_connections` 只返回该连接
- [x] 作用域外 connectionId 的工具调用被拒绝，错误包含「不在当前任务授权范围内」
- [ ] 无 Tab 时作用域为「全部连接」，可列出全部连接
- [x] 策略单测覆盖 allow / ask / deny，审批超时按拒绝
- [ ] 审计日志出现工具调用记录，密码字段已脱敏
- [x] 重启后 Agent / Copilot 会话 ID 复用成功，界面历史恢复
- [ ] 会话恢复失败时自动新建，不阻塞对话
- [ ] P3-07、P3-09、P3-11、P3-12 手工用例通过

## 风险与待定

- DSH `session/resume` 要求 cwd 完全一致；用户更换主目录后会新建会话。
- 两个应用实例共用 `DSH_HOME` 会冲突，需在验收前关闭旧实例；单实例锁另评估。
- 当前没有变更类工具，ask 路径主要通过策略单测验证，P4 接入写工具后再做端到端验收。
- localStorage 容量有限，历史按 60 条截断，超长消息截断到 20000 字符。
