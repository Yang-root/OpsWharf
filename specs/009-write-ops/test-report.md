# 009 阶段测试报告

## 环境

- 系统：Windows（开发机）
- Node：24.21.0（DSH 独立运行时）
- 应用版本：0.1.0
- 测试数据：本机 MySQL / Redis 测试服务（人工用例待执行）

## 自动验证

| 项目 | 命令 / 方式 | 结果 | 备注 |
|---|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 | |
| 单元测试 | `npm test` | 通过 | 83 passed / 15 skipped；新增写守卫与审计 CSV 用例 |
| 构建 | `npm run build` | 通过 | main / preload / renderer 全部产出 |

## 单元测试明细

| 模块 | 用例数 | 覆盖内容 |
|---|---|---|
| `sql-write-guard.test.ts` | 5 | 允许 INSERT / UPDATE / DELETE；拒绝无 WHERE、DDL、多语句、注释绕过、INTO OUTFILE |
| `redis-write-guard.test.ts` | 7 | 白名单放行；FLUSHALL / CONFIG / EVAL / KEYS 拒绝；阻塞命令；拼接字符；参数数量；读写分类与键提取 |
| `audit-format.test.ts` | 5 | 参数脱敏与截断；JSONL；CSV 列顺序与逗号/引号转义 |

## 手工验收（2026-12-11 集中验收）

环境：本机 MySQL 127.0.0.1:3306（测试库 `shop`，10 万行 users/orders）、本机 Redis 127.0.0.1:6379；界面走查通过 CDP 驱动真实 Electron 窗口完成。

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| P4-01 | 带 WHERE 的 UPDATE 确认流 | 通过 | `UPDATE shop.users SET city='验收城' WHERE id=1` → 弹窗「预估影响 1 行」→ 输入连接名确认 → 「已执行 UPDATE，影响 1 行，耗时 19ms」；复查数据已变更，随后改回原值 |
| P4-02 | 二次确认输入错误 | 通过 | 输入 `mysq` 时「确认执行」按钮保持禁用；输入 `mysql` 才可点击 |
| P4-03 | 只读连接执行写 | 通过 | 只读连接执行 UPDATE → 「执行失败：该连接为只读，禁止写操作」；预估入口同样拒绝（主进程日志 query:impact 拒绝） |
| P4-04 | 无 WHERE 的 UPDATE/DELETE、DDL、多语句 | 通过 | 无 WHERE → 「UPDATE 必须包含 WHERE 条件，已拒绝全表变更」；DROP/ALTER → 「只允许执行 SELECT / SHOW / EXPLAIN / DESC 语句」；`SELECT 1; DELETE …` → 「第 2 条语句不可执行：包含写操作，脚本未执行」 |
| P4-05 | Agent 写工具审批拒绝 / 超时 | 未执行 | AI 引擎启动失败：`AI 引擎响应超时：initialize`（dsh 子进程未响应），无真实会话可触发审批 |
| P4-06 | 审计导出 | 部分通过 | 审计记录字段齐全：`at/source/tool/connectionId/status/durationMs/approval/confirmedBy/args`（见 ai-audit.jsonl 中 `ui_mysql_write`、`ui_redis_write` 记录）；CSV 列与转义由 `audit-format.test.ts` 6 项单测覆盖。导出按钮会打开系统「另存为」对话框，自动化环境无法完成原生对话框交互，未完成端到端落盘 |
| P4-07 | Redis 危险命令拒绝 + SET/DEL 可执行 | 通过 | FLUSHALL → 「命令 FLUSHALL 永久禁用」；CONFIG/EVAL 同理；KEYS → 「禁止使用 KEYS，请改用 SCAN」；关闭只读后 `SET opswharf:acc:test hello` 确认执行返回 `OK`，`DEL` 返回 `1` |
| 附加 | Redis 写后刷新 | 通过 | SET 后自动重扫；`opswharf:*` 分页扫描到 `opswharf:acc:test`（STRING/永久），详情显示长度 5；DEL 后 `GET` 返回 `(nil)` |

## 缺陷与限制

| 级别 | 描述 | 状态 |
|---|---|---|
| P1 | Redis 连接被强制只读（连接服务写死 `readonly=true` + 连接对话框禁用只读开关），导致 P4-07「SET / DEL 确认后可执行」与 Agent `ops_redis_write` 必然被拒绝，与 009 spec 冲突 | 已修复：`connection.service.ts` 允许 Redis 按用户选择只读；`ConnectionDialog` 放开 Redis 只读开关。复测 SET/DEL 通过 |
| P2 | `EXPLAIN` 的 rows 为估算，JOIN 场景可能偏大 | 文案已标注「预估」 |
| P2 | mysql2 `affectedRows` 与实际变更行数在未改值时可能不同 | 文案统一用「影响行数」 |
| P2 | 审计文件无轮转与大小上限 | 012 阶段处理 |
| P2 | Redis 分页扫描时首页可能不含目标键，界面提前显示「没有匹配的键」 | 待优化提示文案 |
| P3 | 写审批依赖窗口存在；无窗口时 Agent 写工具直接拒绝 | 符合安全预期 |

## 结论

自动验证通过（typecheck / 单测 / build）。手工验收：P4-01、P4-02、P4-03、P4-04、P4-07 与 Redis 写后刷新通过；P4-05 因 AI 引擎无法启动未执行；P4-06 字段与格式已验证，原生导出对话框未完成自动化。验收中发现并修复 Redis 只读写死的 P1 缺陷。
