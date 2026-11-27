# 007 阶段测试报告

## 环境

- 系统：Windows（开发机）
- Node：24.21.0（DSH 独立运行时）
- 应用版本：0.1.0
- DSH：`@deepseek-ai/dsh@0.2.3-alpha.2`，profile `ops`
- 测试数据：`tests/fixtures`，本机 MySQL / Redis / SSH 测试服务

## 自动验证

| 项目 | 命令 / 方式 | 结果 | 备注 |
|---|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 | |
| 单元测试 | `npm test` | 通过 | 52 passed / 15 skipped；新增脱敏、Prompt、SQL 提取与 diff 用例 |
| 构建 | `npm run build` | 通过 | main / preload / renderer 全部产出 |
| 双会话 | DSH ACP 冒烟 | 通过 | 同一 DSH 进程创建 Agent（HTTP MCP）与 Copilot（`mcpServers: []`）两个会话 |
| 空 MCP | DSH ACP 冒烟 | 通过 | `session/new` 接受空 `mcpServers`，Copilot 无工具 |
| 会话能力 | `initialize` | 通过 | DSH 声明 `close` / `list` / `resume`，为 008 会话恢复预留 |

## 手工验收（待执行）

| 编号 | 用例 | 结果 | 备注 |
|---|---|---|---|
| 007-01 | 打开 SQL Tab，Copilot 生成 SQL | 待测 | 需真实 DeepSeek Key |
| 007-02 | 建议以 diff 展示，未点击前编辑器不变 | 待测 | |
| 007-03 | 点击应用后编辑器更新，结果区不自动执行 | 待测 | |
| 007-04 | 点击放弃后编辑器不变 | 待测 | |
| 007-05 | Prompt 含连接信息与 SQL，不含密码 | 待测 | 可通过脱敏单测与代码审查佐证 |
| 007-06 | Copilot / Agent 消息互不串台 | 待测 | |
| 007-07 | 切换 API Key 或重启后可重新生成 | 待测 | |

## 缺陷

| 级别 | 描述 | 状态 |
|---|---|---|
| P2 | 两个应用实例共用同一 `DSH_HOME` 时，后启动实例的 DSH 子进程会退出，AI 引擎进入 error | 已知，待评估单实例锁；不影响单实例正常使用 |

## 结论

自动验证通过；人工验收待执行。执行前需关闭已有的应用实例，确保只有一个进程占用 `DSH_HOME`。
