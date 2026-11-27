# 006 任务清单

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T0 | 安装依赖 | `apps/desktop` 精确安装 `@deepseek-ai/dsh@0.2.3-alpha.2`，`package.json` 为 `0.2.3-alpha.2` | 完成（685 包；npm 提示 Node 24.21 < 24.22.3，运行改用独立 Node） |
| T1 | 提取 profile | `resources/dsh/profiles/ops/{package.json,cordis.patch.yml}` 落地，包含全部禁用行与 persona | 完成 |
| T2 | Profile 落地与启动参数 | `ai/profile.ts` 完成资源定位、哈希同步、Node 解析与子进程参数构造 | 完成 |
| T3 | ACP 客户端 | `ai/acp-client.ts` 支持 NDJSON 请求/响应、通知、服务端请求、取消与 stderr 缓冲 | 完成（单测通过） |
| T4 | AiEngine | `ai/engine.ts` 启动/停止、会话创建、prompt、cancel、事件归一化、进程退出处理 | 完成 |
| T5 | MCP server | `ai/mcp/server.ts` 实现 Streamable HTTP、Bearer 鉴权、`initialize`/`tools/list`/`tools/call` | 完成（与 DSH 所用 MCP 客户端握手/列工具/调用测试通过） |
| T6 | 只读工具 | `ai/mcp/tools.ts` 注册 7 个 `ops_*` 工具；SQL/Redis 走既有 guard；`ssh.service.readConnectionMetrics` 落地 | 完成 |
| T7 | IPC 与 preload | `ai.controller.ts` 注册 `ai:*`；`shared/api.ts` 增加类型；`preload/index.ts` 暴露 `ai`；`main/index.ts` 注册并退出时 stop | 完成 |
| T8 | AI 面板 | `ai.store.ts` + `AiPanel.tsx` 支持 Key 配置、发送、流式消息、工具状态、停止与错误 | 完成（待手工验收） |
| T9 | 验证 | `npm run typecheck`、`npm test`、`npm run build` 通过；DSH profile dump 与 ACP 冒烟通过 | 完成（真实模型调用与 UI 待配置 Key 后手工验收） |

## 验证记录

- `npm run typecheck`：通过。
- `npm test`：37 passed / 15 skipped，新增 ACP 客户端、MCP server、MCP 客户端兼容性、profile 同步测试通过。
- `npm run build`：通过。
- `dsh --profile ops --dump-config`：退出码 0、stderr 为空；所有目标行 `disabled: true`。
- ACP 冒烟（系统 Node 24.21 + Electron 打包的 dsh）：`initialize` 返回协议 v1，`session/new` 返回 sessionId，HTTP MCP server 声明被接受。
- 关键限制：Electron 45.5.0 的 Node 运行时不被 DSH loader 识别，已改为独立 `node` 启动；打包版需随包提供 Node 24+。
