# 007 AI Copilot（上下文建议）

## 背景与目标

P3 第二项。006 已打通 DSH Agent 内核与只读 MCP 工具，但 AI 面板的 Copilot 模式仍是占位。本 spec 补齐 Copilot：结合当前工作区上下文生成 SQL / 命令建议，以 diff 展示，由用户点击应用后再自行执行。

Copilot 与 Agent 共用同一 DSH 子进程，但使用独立的 ACP 会话；Copilot 会话在 `session/new` 时不挂载任何 MCP server，从协议层保证它没有工具执行能力。

## 范围

**做**

- Copilot 专用 ACP 会话：`mcpServers: []`，复用现有 `AiEngine` 子进程
- 上下文注入：当前 SQL Tab 的连接元数据（名称、类型、环境、主机、端口、库）、当前编辑器 SQL、选中片段、最近一次执行错误
- 脱敏：密码字段、带凭据的 URL、手机号、身份证号、私钥块、Bearer Token
- Copilot 回复中的 SQL 代码块提取，以行级 diff 展示
- 「应用」写入发起请求的 SQL Tab 编辑器，「放弃」不改编辑器
- Copilot / Agent 消息、流式状态、工具提示完全隔离
- 单测覆盖脱敏、Prompt 组装、SQL 提取与 diff

**不做**

- 自动执行 SQL，或任何形式的「应用并执行」
- 多轮会话管理、历史列表、会话恢复（留给 008）
- Redis / SSH 专用建议卡片（两种模式下仍可对话，但不提供应用按钮）
- 模型切换、提示词自定义、附件
- Agent 权限、审批、审计（008）
- Copilot 会话持久化到磁盘（重启后重新开始）

## 用户故事

1. 作为运维，我打开 `mysql-prod` 的 SQL Tab，问「查最近一周下单最多的用户」，Copilot 结合当前库生成 SQL，并以 diff 展示。
2. 作为运维，我点击「应用」后 SQL 进入编辑器，但不会自动执行；点击「放弃」后编辑器保持原样。
3. 作为运维，我编辑器里贴了带密码的连接串或手机号，发送前会被脱敏。
4. 作为运维，我切到 Agent 时只看到 Agent 的对话，Copilot 的消息不会串台。

## 界面与交互

- 顶部 Copilot / Agent 切换沿用现有控件；切换后消息列表与输入状态按模式独立。
- Copilot 空态：说明会读取当前 SQL Tab 的连接与语句，建议先插入编辑器、由用户确认后执行。
- 助手消息下方展示「建议 SQL」卡片：
  - 等宽字体展示提取出的 SQL；
  - 行级 diff：删除行红色、增加行绿色、未变行灰色，最多展示 200 行；
  - 按钮「应用」「放弃」；
  - 固定提示「应用只写入编辑器，不会执行」。
- 应用目标为发起请求时的 SQL Tab：
  - 该 Tab 仍存在且连接一致时执行 `updateSql`；
  - Tab 已关闭或已切换连接时禁用应用，并提示重新发起。
- 流式输出期间保留「停止」按钮；停止后已有的部分回复保留，不生成建议卡片。

## 接口契约

| 通道 | 方向 | 参数 | 返回 |
|---|---|---|---|
| `ai:start` | invoke | — | `{ sessionId, copilotSessionId }` |
| `ai:copilot` | invoke | `AiCopilotInput` | `{ accepted: true }` |
| `ai:prompt` | invoke | `AiPromptInput` | `{ accepted: true }` |
| `ai:cancel` | invoke | `AiSessionInput` | `void` |
| `ai:event` | 主进程 → 渲染 | `AiEvent` | — |

```ts
export type AiMode = 'copilot' | 'agent'

export interface AiWorkspaceContext {
  connectionId: string
  /** 当前编辑器内容，已由渲染层读取 */
  sql?: string
  /** 当前选中片段 */
  selection?: string
  /** 最近一次执行错误 */
  error?: string
}

export interface AiCopilotInput {
  text: string
  context?: AiWorkspaceContext
}

export interface AiPromptInput {
  sessionId: string
  text: string
}

export interface AiStartResult {
  sessionId: string
  copilotSessionId: string
}

export type AiEvent =
  | { type: 'status'; status: AiStatus }
  | { type: 'delta'; mode: AiMode; sessionId: string; text: string }
  | { type: 'thought'; mode: AiMode; sessionId: string; text: string }
  | { type: 'tool'; mode: AiMode; sessionId: string; toolCallId: string; title: string; status: string }
  | { type: 'done'; mode: AiMode; sessionId: string; stopReason: string }
  | { type: 'error'; mode?: AiMode; sessionId: string | null; message: string }
```

- `ai:start` 幂等：两个会话都可用时直接返回。
- `ai:copilot` 必须使用 Copilot 会话；`ai:prompt` 必须使用 Agent 会话。
- 同一会话同时只允许一个进行中的 prompt，重复请求返回可读错误。
- 事件中的 `mode` 由主进程按 `sessionId` 映射，渲染层不再猜测。

## 数据模型

- 渲染层 `ai.store`：`messages: Record<AiMode, AiMessage[]>`、`streaming: Record<AiMode, boolean>`。
- `AiMessage` 增加 `connectionId?: string`（Copilot 发起时的目标连接）与 `suggestion: { sql: string } | null`。
- 建议卡片在 `done` 事件后从最后一条助手消息的最后一个 ` ```sql ` 代码块提取；没有代码块则不生成卡片。
- 不落盘；重启后 Copilot 对话清空。

## 权限与安全

1. Copilot 会话不挂载 MCP server，模型无任何工具可调用，不依赖提示词约束。
2. 主进程只读取连接元数据，不读取 `secrets.json`；Prompt 中不出现用户名、密码、私钥。
3. 发送前对用户输入、当前 SQL、选中片段统一执行 `maskSensitive`：
   - `password|passwd|pwd|secret|token|api_key` 后的值；
   - `scheme://user:pass@host` 中的密码；
   - 11 位手机号；
   - 18 位身份证号；
   - PEM 私钥块；
   - `Bearer xxx`。
4. SQL 执行仍由渲染层显式触发，应用建议不会调用 `query.run`。
5. Copilot 事件与其他 IPC 错误不包含 API Key。

## 验收标准

- [x] `npm run typecheck`、`npm test`、`npm run build` 通过
- [x] Copilot 会话创建参数中 `mcpServers` 为空数组
- [ ] 提问后生成 SQL 并以 diff 展示，未点击应用前编辑器内容不变
- [ ] 点击应用后编辑器内容为建议 SQL，结果区不自动执行；点击放弃后不变
- [x] Prompt 包含连接名、主机、端口、库名与当前 SQL，不包含密码/私钥
- [x] 脱敏单测覆盖密码字段、带凭据 URL、手机号、身份证、私钥五类
- [ ] Copilot 与 Agent 消息互不串台，流式状态互不影响
- [ ] 引擎未启动或启动失败时可重试，错误可读

## 风险与待定

- Copilot 与 Agent 共用 `ops` profile 的 persona；通过 Prompt 明确「只建议、不调用工具」弥补，后续可评估独立 Copilot profile。
- DSH `session/new` 是否接受空 `mcpServers` 需要实测；若不接受，改为不带该字段并验证。
- 模型可能返回多个 SQL 块或无 SQL 块：固定取最后一个 `sql` 代码块；无则只展示文本。
- 脱敏正则可能误伤 SQL 字符串字面量中的手机号/身份证；按「宁可多脱敏」处理。
- 长 SQL 会占用上下文：单段截断到 4000 字符并提示已截断。
