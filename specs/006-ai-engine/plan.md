# 006 技术方案

## 分层

| 层 | 文件 | 职责 |
|---|---|---|
| Profile | `apps/desktop/resources/dsh/profiles/ops/package.json` | 声明 `dsh-base` + `dsh-acp-app` 两个 bundle |
| Profile | `apps/desktop/resources/dsh/profiles/ops/cordis.patch.yml` | 禁用本地执行工具，设置运维 persona 与只读权限 |
| Boot | `main/ai/profile.ts` | 资源定位、哈希同步到 `userData/dsh/profiles/ops`、构造子进程参数与环境 |
| Engine | `main/ai/engine.ts` | 生命周期、会话映射、事件归一化、MCP 启停、错误与退出处理 |
| Protocol | `main/ai/acp-client.ts` | stdio NDJSON JSON-RPC 客户端、请求关联、服务端请求应答 |
| MCP | `main/ai/mcp/server.ts` | Streamable HTTP 传输、Bearer 鉴权、JSON-RPC 分发 |
| MCP | `main/ai/mcp/tools.ts` | 只读工具注册表，调用现有 services |
| Controller | `main/controllers/ai.controller.ts` | `ai:*` IPC 注册与事件定向发送 |
| Shared | `src/shared/api.ts` | `AiStatus`、`AiEvent`、`DesktopApi.ai` |
| Preload | `src/preload/index.ts` | 暴露 `ai` 方法与事件订阅 |
| View | `renderer/src/stores/ai.store.ts` | 消息、状态、流式事件消费 |
| View | `renderer/src/components/ai/AiPanel.tsx` | Key 配置、消息列表、输入与停止 |

## 依赖

- `@deepseek-ai/dsh@0.2.3-alpha.2`（精确版本，安装前需用户批准）：提供 `dsh` CLI、profile 加载、base/acp-app bundle。
- 其余零新增依赖：ACP 客户端用 `node:child_process` + 行缓冲；MCP server 用 `node:http`；Token 用 `node:crypto`。

## 关键决策

1. **子进程 + ACP，而不是内嵌 SDK**：DSH 的 ACP 是官方自动化边界，崩溃可隔离，主进程不接触 DSH 类型；后续若要瘦客户端再评估 `loadProfileDirectory`。
2. **只禁用行，不改 bundle**：`dsh-base` 仍是第一个 bundle，通过 profile patch 按 id 关闭本地执行、文件、Web、子代理、Skill、Goal、Plan、Todo、用户提问；保留 LLM/Session/Agent/MCP/ACP 的服务依赖。升级 DSH 后必须重新核对行 id。
3. **MCP 跑在主进程**：工具需要 `safeStorage` 解密的连接凭据与现有 connectors；独立子进程无法访问 Electron 能力。选用 Streamable HTTP + 随机端口 + Bearer Token，ACP `session/new` 直接声明该 server。
4. **只读工具**：SQL 复用 `assertReadOnlySql`，Redis 复用 `assertReadOnlyRedisCommand`，SSH 只执行固定指标模板；不提供任何写操作，因此本阶段没有审批 UI。若 ACP 仍发 `session/request_permission`，统一拒绝并提示。
5. **API Key 只进 safeStorage**：`setApiKey` 写入后重启引擎，以环境变量传给子进程；渲染层只拿到 `configured` 布尔值。
6. **Profile 运行时复制**：打包后 `resources` 只读且可能是 asar，统一同步到 `userData/dsh/profiles/ops`；用两份文件内容的 SHA-256 判断是否需要覆盖，绝不清理 `sessions`。
7. **独立 Node 启动方式**：DSH 的 loader 只适配特定 Electron 版本，`ELECTRON_RUN_AS_NODE` 在 Electron 45.5.0 上直接启动失败；改为 `node @deepseek-ai/dsh/lib/bin.js --profile ops`，依次尝试 `DSH_NODE_PATH`、`npm_node_execpath`、PATH。`shell: false`，参数数组传递。
8. **会话粒度**：一次应用运行一个 ACP 会话；`ai:start` 幂等。多会话/历史恢复留给后续。
9. **事件定向**：记录创建会话的 `WebContents.id`，只向该窗口发送 `ai:event`，与 SSH 会话模式一致。

## 风险

- MCP 最小 HTTP 实现与官方 SDK 的协议细节（`initialize` 版本、SSE 可选、`Mcp-Session-Id`）需要实测；不兼容时退回 stdio MCP + 主进程 stdio 桥。
- DSH alpha 的行 id / profile 清单可能变化；升级时用 `dsh --profile ops --dump-config` 校验。
- 百包依赖安装慢，可能触发代理/镜像问题；安装步骤单独作为审批任务。
- DSH 无法在 Electron 45.5.0 的 Node 模式下启动（运行时指纹不支持），当前依赖系统 Node 24+；打包版需随包分发 Node 或调整 Electron 版本。
