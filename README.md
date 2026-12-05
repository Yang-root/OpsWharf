# OpsWharf

> 本地直连的 AI 运维工作台。把 MySQL / PostgreSQL / SQLite / MongoDB / Redis / SSH 收进一个窗口。

OpsWharf 是一个本地优先的桌面运维工作台：连接、凭据和历史全部留在本机；AI 在明确的作用域与审批规则下执行查询、排障和受控写操作。

## 功能

- **多类型连接**：MySQL、PostgreSQL、SQLite、MongoDB、Redis、SSH，统一连接树与命令面板。
- **SQL 工作区**：多标签、执行与结果表格、历史、收藏、CSV 导出、执行计划与 SQL 优化建议。
- **Redis 工作区**：概览、键扫描、键详情、TTL 与受审计的写命令。
- **SSH 工作台**：终端、SFTP、端口隧道、主机指标。
- **MongoDB 只读工作区**：数据库 / 集合 / 索引浏览，`find / aggregate / count / distinct`，表格与 EJSON 视图。
- **AI Copilot 与 Agent**：自然语言查询、结果自动落到工作区、排障与诊断剧本。
- **治理能力**：连接作用域、只读策略、写操作审批、本地审计日志。
- **运维能力**：巡检、诊断、定时任务、告警与看板。

## 安全设计

- 连接密码加密存储，不写入导出文件，也不作为 AI 上下文发送。
- AI 工具只暴露结构化只读能力；写操作必须经过界面审批。
- MongoDB 不提供 shell、`eval`、写操作与写入型聚合。
- 所有 AI 工具调用写入本地 `ai-audit.jsonl`，包含工具名、耗时与结果状态，不记录文档内容与密码。

## 技术栈

Electron + electron-vite + React + TypeScript + Zustand + Tailwind CSS + CodeMirror + xterm.js + Vitest。

数据库与远程连接使用 `mysql2`、`pg`、`sqlite`、`mongodb`、`ioredis`、`ssh2`。

## 快速开始

```bash
cd apps/desktop
npm install
npm run dev
```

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
apps/desktop   Electron 桌面端
specs          规格、任务与验收记录
docs           方案设计与开发文档
tests          测试
```

## 状态

开发中，尚未发布。

## 许可证

本项目以 [MIT](./LICENSE) 协议发布。

AI 引擎使用 [`@deepseek-ai/dsh`](https://www.npmjs.com/package/@deepseek-ai/dsh)（MIT，Copyright (c) 2026 DeepSeek），随应用运行并按需分发；`vendor/deepseek-harness` 是 DSH 源码的本地只读参考副本，不包含在本仓库中。分发本项目或其安装包时须保留上述版权与许可声明，详见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
