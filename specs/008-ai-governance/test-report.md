# 008 阶段测试报告

## 环境

- 系统：Windows（开发机）
- Node：24.21.0（DSH 独立运行时）
- 应用版本：0.1.0
- DSH：`@deepseek-ai/dsh@0.2.3-alpha.2`，profile `ops`
- 测试数据：本机 MySQL / Redis / SSH 测试服务

## 自动验证

| 项目 | 命令 / 方式 | 结果 | 备注 |
|---|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 | |
| 单元测试 | `npm test` | 通过 | 69 passed / 15 skipped；新增 scope、policy、audit、session-state 用例 |
| 构建 | `npm run build` | 通过 | main / preload / renderer 全部产出 |
| 双会话 | DSH ACP 冒烟 | 通过 | Agent（HTTP MCP）+ Copilot（空 MCP）同进程创建 |
| 会话恢复 | DSH ACP 冒烟 | 通过 | 关闭后新进程 `session/resume` Agent 与 Copilot 成功，`session/list` 可见 |
| 作用域 | 单测 | 通过 | null 不限制、空数组全禁、作用域外抛错 |
| 权限策略 | 单测 | 通过 | read→allow、edit/delete/execute→ask、未知→deny；option 选择正确 |
| 审计 | 单测 | 通过 | 参数脱敏、1000 字符截断、JSONL 单行 |

## 手工验收（待执行）

| 编号 | 用例 | 结果 | 备注 |
|---|---|---|---|
| 008-01 | 当前 Tab 作用域下列连接 | 待测 | Agent 应只看到该连接 |
| 008-02 | 要求访问作用域外连接 | 待测 | 工具应返回拒绝原因 |
| 008-03 | 无 Tab 时作用域为全部连接 | 待测 | |
| 008-04 | 审计日志出现 ops_* 调用 | 待测 | `%APPDATA%/ops-agent-desktop/ai-audit.jsonl` |
| 008-05 | 重启后历史与会话恢复 | 待测 | 继续追问上一轮结论 |
| 008-06 | 审批条显示与超时拒绝 | 待测 | 当前无写工具，需 P4 端到端 |
| 008-07 | P3-12 断网/超时错误与重试 | 待测 | |

## 缺陷与限制

| 级别 | 描述 | 状态 |
|---|---|---|
| P2 | 两个应用实例共用 `DSH_HOME` 时后启动实例 DSH 退出 | 已知，验收前关闭旧实例 |
| P3 | 当前没有变更类工具，ask 路径仅由策略单测覆盖 | P4 接入写工具后补端到端 |
| P3 | 审计文件无轮转，长期使用体积增长 | P4 导出时处理 |

## 结论

自动验证通过；手工验收待执行。执行前需关闭已有应用实例，并确保只运行一个进程。

## 后续变更说明（009）

- 009 接入写工具后，P3-08「写操作工具默认不在工具表中出现」的结论已变更：Agent 工具表新增 `ops_mysql_write` / `ops_redis_write`，但每次执行前必须经界面审批，拒绝或超时都不执行；对应 MCP 标注 `readOnlyHint: false`。审批与审计的端到端用例改由 009 覆盖。

