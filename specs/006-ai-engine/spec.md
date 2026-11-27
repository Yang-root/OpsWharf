# 006 AI 引擎（DSH 核心接入）

## 背景与目标

P3 第一项。从 `vendor/deepseek-harness`（DSH `0.2.3-alpha.2`）中只提取 Agent 内核、ACP 通信与 MCP 工具链，接入 Electron 主进程，为运维工作台提供可对话、可调用只读运维工具的 AI 能力。

不复制 DSH 源码，不引入本地命令执行、文件读写、Web、子代理、Skill、Goal、Todo、Plan 等能力。DSH 作为独立子进程运行，主进程通过 ACP stdio 驱动；运维工具以 MCP server 形式注入。

## 范围

**做**

- 自定义 DSH profile `ops`：`dsh-base` + `dsh-acp-app`，禁用全部本地执行/越权行，保留 LLM、Session、Agent、MCP、ACP
- 主进程 `AiEngine`：Profile 落地、子进程生命周期、ACP 客户端、会话与事件归一化
- 进程内 MCP Streamable HTTP server：只读 MySQL / Redis / SSH 工具，复用现有 `services`
- AI IPC 与 preload：状态、保存 API Key、创建会话、发送、取消、事件订阅
- AI 面板：API Key 配置、消息流式展示、工具调用提示、停止与错误提示
- 精确锁定 `@deepseek-ai/dsh@0.2.3-alpha.2`（安装需单独批准）

**不做**

- 变更类工具与审批交互（写 SQL、Redis 写命令、SSH 任意命令、文件修改）→ P4
- 会话历史列表 / 恢复 / 导出、工具卡片富展示、上下文附件
- 内嵌 DSH（`loadProfileDirectory`）或自建 thin launcher；本阶段用官方 CLI
- 安装包体积优化、`extraResources` 打包配置
- DeepSeek 以外的模型供应商

## 用户故事

1. 作为运维，我想在 AI 面板里问「列出我的生产 MySQL 连接」，Agent 能调用只读工具并给出结果。
2. 作为运维，我想让 Agent 对某台机器做状态排查，它只能跑固定只读诊断，不会执行我未授权的命令。
3. 作为运维，我能在应用内配置 DeepSeek API Key，无需手工装 DSH 或写配置文件。
4. 作为开发者，AI 能力通过 `AiEngine` 接口隔离，渲染层与业务层不出现 DSH 类型。

## 架构与流程

```text
Renderer AiPanel
  │ ipc: ai:start / ai:prompt / ai:cancel
  ▼
main/ai/engine.ts (AiEngine)
  │ spawn: <node> @deepseek-ai/dsh/lib/bin.js --profile ops
  │ env: DSH_HOME=<userData>/dsh, DEEPSEEK_API_KEY=..., DSH_TELEMETRY_DISABLED=1
  ▼
DSH child (ACP stdio, NDJSON JSON-RPC)
  │ session/new { cwd, mcpServers: [ {type:'http', name:'ops', url, headers} ] }
  ▼
main/ai/mcp/server.ts (127.0.0.1 随机端口, Bearer Token)
  └─ tools.ts → connection.service / query.service / redis.service / ssh.service
```

### Profile

- 源目录：`apps/desktop/resources/dsh/profiles/ops/`
- 运行时目录：`<userData>/dsh/profiles/ops/`；启动时按内容哈希同步，不删除 `<userData>/dsh/sessions`
- `package.json`：
  - `name: "dsh-profile-ops"`、`private: true`
  - `dsh.profile.bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app"]`
- `cordis.patch.yml` 禁用行（按 id）：
  - 插件管理与热更新：`plugin-manager`、`tool-plugin-manager`、`hmr`、`config-editor`、`settings`
  - 命令执行：`tool-bash`、`tool-pwsh`、`tool-jobs`
  - 文件：`tool-fs`、`tool-fs-search`、`fs-observation-policy`
  - 说明：保留 `bash-sandbox` / `pwsh-sandbox` 作为 `shell` 服务提供者，保留 `fs-sandbox` 作为 `fs` 服务提供者；它们不注册任何面向模型的工具，仅避免 `permission`、`working-directory` 因缺少服务挂在 pending。
  - Skill：`skill`、`skill-filesystem`、`tool-skill`、`upstream-skills`
  - 子代理与工作流：`subagent`、`agent-team`、`tool-agent-team`、`subagent-spawn-in-process`、`subagent-fork-in-process`、`tool-subagent`、`tool-subagent-fork`、`tool-subagent-control`、`ptc-runtime`、`workflow-ptc`、`tool-workflow`
  - Goal / Plan / Todo：`goal`、`goal-round-driver`、`command-goal`、`tool-goal`、`plan-mode`、`tool-todo`
  - Web：`web`、`web-search-deepseek`、`web-deepseek-api`、`web-fetch-http`、`tool-web`
  - 交互提问：`user-questions`
- `cordis.patch.yml` 覆盖行：
  - `system-prompt`：`personaPrefix` 为运维 Agent 提示词（说明只用 MCP 只读工具、禁止编造执行结果、证据优先）
  - `session-title-llm`：`disabled: true`（与 acp-app 一致，省一次模型调用）
  - `agent-default-model`：保持 `deepseek-official / deepseek-flash`
- 环境变量：
  - `DSH_HOME`、`DEEPSEEK_API_KEY`、`DSH_TELEMETRY_DISABLED=1`
  - `DSH_PERMISSION_MODE=read-only`（本地工具已禁用，仍固定最严权限）
  - 继承 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` 与 `PATH`
  - Node 运行时依次取 `DSH_NODE_PATH`、`npm_node_execpath`、PATH 中的 `node`

### MCP 工具契约

名称统一 `ops_` 前缀，全部只读，返回 JSON 文本；单次结果上限 64 KB，超出截断并标记。

| 工具 | 入参 | 返回 | 复用 |
|---|---|---|---|
| `ops_list_connections` | 无 | `{ id, name, type, host, port, database, env, readonly }[]` | `models/connection.repository.readConnections` |
| `ops_mysql_query` | `{ connectionId, sql }` | `QueryResult` | `services/query.service.runQuery`（内置 SQL 只读校验） |
| `ops_redis_overview` | `{ connectionId }` | `RedisOverview` | `services/redis.service.getOverview` |
| `ops_redis_scan` | `{ connectionId, db, cursor?, pattern?, count? }` | `RedisScanResult` | `services/redis.service.scan` |
| `ops_redis_inspect` | `{ connectionId, db, key }` | `RedisKeyDetail` | `services/redis.service.inspect` |
| `ops_redis_command` | `{ connectionId, db, command }` | `RedisCommandResult` | 先 `services/redis-guard.assertReadOnlyRedisCommand`，再 `services/redis.service.command` |
| `ops_ssh_metrics` | `{ connectionId }` | `SshMetrics` | 新增 `services/ssh.service.readConnectionMetrics`：短连接 + 固定模板采集后立即关闭 |

工具注册时声明 `annotations.readOnlyHint: true`；不暴露任何写操作、任意 SQL、任意 SSH 命令。

### ACP 客户端

`main/ai/acp-client.ts`，零第三方依赖，child stdio 上按行 JSON-RPC：

- 客户端 → DSH：`initialize`、`session/new`、`session/prompt`、`session/cancel`、`session/close`
- DSH → 客户端：`session/update`（通知）、`session/request_permission`（请求）
- `initialize` 声明 `clientCapabilities` 为空对象；握手超时 15s
- 收到 `session/request_permission` 一律返回 `reject-once`，并向渲染层发 `error` 事件「当前版本不支持变更操作审批」
- stderr 保留最近 200 行环形缓冲，仅在错误事件中附带最后 20 行
- 子进程退出：状态置 `error`，保留错误原因；下一次 `ai:start` 重新拉起

### 事件归一化

```ts
export type AiEngineState = 'stopped' | 'starting' | 'ready' | 'error'

export interface AiStatus {
  state: AiEngineState
  configured: boolean
  version: string | null
  model: string | null
  error: string | null
}

export interface AiMessageEvent {
  type: 'delta' | 'thought'
  sessionId: string
  text: string
}

export type AiEvent =
  | { type: 'status'; status: AiStatus }
  | { type: 'delta'; sessionId: string; text: string }
  | { type: 'thought'; sessionId: string; text: string }
  | { type: 'tool'; sessionId: string; toolCallId: string; title: string; status: string }
  | { type: 'done'; sessionId: string; stopReason: string }
  | { type: 'error'; sessionId: string | null; message: string }
```

`session/update.agent_message_chunk` → `delta`；`agent_thought_chunk` → `thought`；`tool_call` / `tool_call_update` → `tool`；`session/prompt` 完成 → `done`。

## 接口契约

| 通道 | 方向 | 参数 | 返回 |
|---|---|---|---|
| `ai:status` | invoke | — | `AiStatus` |
| `ai:setApiKey` | invoke | `{ apiKey: string }` | `AiStatus` |
| `ai:start` | invoke | — | `{ sessionId: string }` |
| `ai:prompt` | invoke | `{ sessionId, text }` | `{ accepted: true }` |
| `ai:cancel` | invoke | `{ sessionId }` | `void` |
| `ai:event` | 主进程 → 渲染 | `AiEvent` | — |

`DesktopApi.ai` 增加上述方法；`ai:start` 幂等，已有会话时直接返回。事件只发给调用 `ai:start` 的 WebContents。

## 安全边界

1. DSH 子进程按 profile 只保留 agent/llm/session/mcp/acp；本地执行与文件工具全部 `disabled: true`，不依赖提示词约束。
2. MCP server 只绑定 `127.0.0.1`，每次引擎启动生成 32 字节随机 Bearer Token，`Authorization` 不匹配返回 401。
3. MCP 工具输入在主进程校验；SQL 走 `assertReadOnlySql`，Redis 走 `assertReadOnlyRedisCommand`，SSH 只跑固定指标模板。
4. API Key 经 `safeStorage` 存 `secrets.json`，键为 `ai:deepseek`；任何 IPC、事件、日志不返回 Key。
5. 子进程环境不注入连接密码、私钥等业务凭据；连接凭据只留在主进程 MCP 工具执行路径中。
6. 关闭窗口 / 退出应用时 `AiEngine.stop()`：`session/cancel` → `session/close` → 5s 后 `kill`，再关闭 MCP server。
7. `DSH_TELEMETRY_DISABLED=1`，不上报会话数据。

## 数据模型

- `AiStatus` 仅存主进程内存；`configured` 由 `secrets.json` 是否含 `ai:deepseek` 决定。
- 渲染层 `ai.store` 保存当前消息数组（`role: 'user' | 'assistant'`、`text`、`tools[]`），不落盘。
- DSH 会话 JSONL 落在 `<userData>/dsh/sessions`，由 DSH 管理；本阶段不在界面提供历史入口。

## 验收标准

- [x] `npm run typecheck`、`npm test`、`npm run build` 通过
- [x] 首次启动创建 `<userData>/dsh/profiles/ops/{package.json,cordis.patch.yml}`，与资源目录一致
- [ ] 未配置 Key 时面板显示配置入口；保存后状态变为 `ready`
- [ ] 提问「列出我的连接」触发 `ops_list_connections`，回答包含真实连接名，不含密码
- [ ] 指定 MySQL 连接执行 `SELECT ...` 成功；`DELETE` / 多语句被拒绝并回传错误
- [ ] Redis 扫描 / 详情 / 只读命令可用；`SET`、`FLUSHALL` 被拒绝
- [ ] SSH 指标工具返回负载/内存/磁盘，失败时字段为 null
- [ ] 要求「执行 shell 命令」「删除文件」「联网搜索」时，模型无对应工具可调用，不得出现真实执行
- [ ] 杀掉 DSH 子进程后面板显示错误，可重新启动
- [ ] `%APPDATA%` 与日志中无 DeepSeek API Key 明文

## 风险与待定

- DSH 为 developer preview，官方声明会有破坏性变更且未做安全审计；升级必须重新跑本 spec 的验收与 profile 行 id 核对。
- `@deepseek-ai/dsh` 依赖树约百个包，安装体积与打包方式待 P4 处理；当前只在 `apps/desktop` 本地依赖中安装。
- Windows 下 DSH 的 `node-addon-require-builtin` 不识别 Electron 45.5.0 运行时（仅支持 43/44/44.7/44.11.5/45.0.0-alpha.6），因此必须以独立 Node 24+ 进程启动，不能使用 `ELECTRON_RUN_AS_NODE`；本机 Node 24.21.0 实测可启动，但低于 DSH 声明的 24.22.3。
- Node 运行时依赖用户环境；打包版需在 P4 随应用分发 Node 或改用受支持的 Electron 版本。
- MCP Streamable HTTP 的最小实现需兼容 DSH 使用的 `@modelcontextprotocol/sdk` 客户端；若不兼容，退回 stdio MCP + 主进程桥接方案（需重新评审）。
- 模型网络访问依赖用户环境代理；无代理且无法直连时引擎可用但请求报错，面板需展示可读错误。
- API Key 计费与额度由用户自行承担。
