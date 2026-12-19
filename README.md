# OpsWharf

> 本地直连的 AI 运维工作台。把 MySQL / PostgreSQL / SQLite / MongoDB / Redis / SSH / Kubernetes / S3 收进一个窗口，让模型在可审计的边界内取证、诊断与执行。

OpsWharf 是一个本地优先的桌面运维工作台：连接、凭据和历史全部留在本机；AI 在明确的作用域与审批规则下执行查询、排障和受控变更。

## 功能

### 数据与远程

- **多类型连接**：MySQL、PostgreSQL、SQLite、MongoDB、Redis、SSH，统一连接树与命令面板。
- **SQL 工作区**：多标签、执行与结果表格、历史、收藏、CSV 导出、执行计划与 SQL 优化建议。
- **Redis 工作区**：概览、键扫描、键详情、TTL 与受审计的写命令。
- **MongoDB 只读工作区**：数据库 / 集合 / 索引浏览，`find / aggregate / count / distinct`，表格与 EJSON 视图。
- **SSH 工作台**：终端、SFTP、端口隧道、主机指标。
- **Docker**：不接本地 socket，统一经 SSH 执行固定的 Docker / Compose 命令。

### 运维闭环

- **日常运维**：定时巡检、诊断剧本、告警聚合降噪、故障事件与恢复、处理手册、服务管理、存储治理、交接班。
- **发布**：发布前检查、批量与灰度发布、发布后观察、失败停止与回滚。
- **专项运维**：配置对比、证书巡检、账号与补丁审查、容量趋势与磁盘增长。
- **诊断工作台**：粘贴时间戳日志与 SSH journal 双窗口比对，本地脱敏与规则分析；标准巡检清单的草稿、复核、发布与按版本执行；资源依赖登记。日志不外发模型，不自动修复。
- **基础设施工作区**：Kubernetes 的负载 / Service / Ingress / 存储卷浏览与 Deployment 受控变更；S3 / MinIO 对象浏览、上传下载与版本删除；所有写动作都要审批并留下操作记录。
- **后台调度**：托盘常驻、心跳与调度缺口提示，应用退出即停止，不驻留系统服务。

### AI 能力

- **Copilot 与 Agent 双模式**：Copilot 生成建议交人工应用；Agent 自主多步取证，输出结论与证据链。
- **并行只读取证**：`ops_collaborate` 一次最多提交 4 个相互独立的只读任务（SQL 查询、Redis 概览、主机指标、诊断剧本、运行历史），并发 2、单任务 30 秒超时，结果由主 Agent 汇总，完整证据落到工作区。
- **多模型提供商**：内置 DeepSeek、OpenAI、Anthropic、Kimi、GLM 预设，并支持 OpenAI / Anthropic / Gemini 兼容的自定义端点。
- **知识库检索**：人工审核的复盘与 Markdown 手册按章节建索引，返回章节级引用；过期、冲突、无答案与作用域外资料显式提示。
- **上下文工程**：角色提示词、连接级记忆、历史摘要、附件与图片分层拼装，按需裁剪；模型不支持图片时自动降级为文字说明。

## 模型接入

- 配置保存在 `userData/ai-models.json`，损坏时自动备份为 `*.bak-<时间戳>` 并回退默认配置。
- 每个提供商的密钥独立加密存储（DeepSeek 复用既有 `ai:deepseek`），界面只显示脱敏预览，配置、patch、日志与审计里都没有明文。
- 启动时把模型配置渲染成 `cordis.patch.yml` 的生成段（`llm-pi-ai` + `acp`，带标记且幂等），密钥只通过子进程环境变量 `OPS_LLM_KEY_*` 注入。
- 切换提供商或模型会停止引擎并在下次提问时新建会话；会话持久化记录模型指纹，避免旧会话沿用旧模型。
- 模型声明支持图片时附件图片才会随请求发送，最终能力以运行时 `initialize` 返回为准。

## 安全设计

- 连接密码加密存储，不写入导出文件，也不作为 AI 上下文发送。
- 默认拒绝 + 任务级作用域：不在作用域内的连接，AI 工具直接拒绝。
- 执行层守卫：SQL 解析器拦截 DDL、多语句与无 WHERE 写；MongoDB 与 Redis 白名单；脚本与文件路径校验。
- 两阶段审批：预览生成一次性审批 ID，执行前复核哈希、目标状态与连接信息；生产连接写操作需二次确认，发布到生产需输入连接名。
- AI 工具只暴露结构化能力；写入、脚本与基础设施变更必须经过界面审批，拒绝同样留痕。
- 所有 AI 工具调用写入本地 `ai-audit.jsonl`，包含工具名、耗时与结果状态，不记录文档内容与密码。
- 定时 AI 分析会话强制无工具、拒绝权限请求并设超时，避免提示注入借分析通道越权。

## 技术栈

- **桌面**：Electron 45 + electron-vite 6 + React 19 + TypeScript 7 + Zustand + Tailwind CSS 4 + CodeMirror + xterm.js。
- **AI 内核**：`@deepseek-ai/dsh` 0.2.3-alpha.2，主进程作为 ACP Client 通过 stdio JSON-RPC 驱动推理子进程；工具协议用 MCP，工具实现、scope、审批与审计全部在主进程。
- **数据访问**：`mysql2`、`pg`、`node:sqlite`、`mongodb`、`ioredis`、`ssh2`、`@aws-sdk/client-s3`。
- **测试**：Vitest（单元 + 按环境启用的真机集成）。

## 快速开始

```bash
cd apps/desktop
npm install
npm run dev
```

开发环境使用 Node.js 24.x。

## 常用脚本

在 `apps/desktop` 目录下执行：

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动开发环境 |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm test` | 运行单元与集成测试 |
| `npm run build` | 构建主进程与渲染层 |

## 目录结构

```
apps/desktop   Electron 桌面端（主进程 / preload / 渲染层）
specs          规格、方案、任务与验收记录（一份功能一套四件套）
docs           方案设计、开发计划与运维文档
slides         项目展示 PPT 的生成脚本与产物
tests          跨模块测试与真机集成素材
vendor         DSH 源码的本地只读参考副本（不随仓库分发）
```

## 项目状态

- [规格与验收索引](docs/规格验收索引.md)，按「规格 → 方案 → 任务 → 测试报告」四件套推进，阶段测试不通过不进入下一阶段。
- 415 个 TypeScript 源文件、约 9.1 万行代码；126 个测试文件。
- 自动化测试 1114 项，其中 64 项真机集成用例按环境跳过。
- 知识库评测集：38 份手册、76 个章节、26 组查询，覆盖无答案、过期、冲突与作用域隔离。
- 开发中，尚未发布；安装包与自动更新未开始。

## 许可证

本项目以 [MIT](./LICENSE) 协议发布。

AI 引擎使用 [`@deepseek-ai/dsh`](https://www.npmjs.com/package/@deepseek-ai/dsh)（MIT，Copyright (c) 2026 DeepSeek），随应用运行并按需分发；`vendor/deepseek-harness` 是 DSH 源码的本地只读参考副本，不包含在本仓库中。分发本项目或其安装包时须保留上述版权与许可声明，详见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
