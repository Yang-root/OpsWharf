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

## 手工验收（待执行）

| 编号 | 用例 | 结果 | 备注 |
|---|---|---|---|
| P4-01 | 带 WHERE 的 UPDATE 确认流 | 待测 | 预估行数、连接名确认、影响行数与耗时 |
| P4-02 | 二次确认输入错误 | 待测 | 数据库应无变化 |
| P4-03 | 只读连接执行写 | 待测 | 预估与执行两个入口都应拒绝 |
| P4-04 | 无 WHERE 的 UPDATE/DELETE、DROP、多语句 | 待测 | 全部拒绝 |
| P4-05 | Agent 写工具审批拒绝 / 超时 | 待测 | 不执行，审计 `approval=denied` |
| P4-06 | 审计导出 | 待测 | CSV 列与中文；含来源、目标、参数、审批、确认人、结果 |
| P4-07 | Redis FLUSHALL / CONFIG / EVAL / KEYS | 待测 | 全拒绝；SET / DEL 确认后可执行 |
| 附加 | Redis 写后刷新 | 待测 | 键列表与详情与新状态一致 |

## 缺陷与限制

| 级别 | 描述 | 状态 |
|---|---|---|
| P2 | `EXPLAIN` 的 rows 为估算，JOIN 场景可能偏大 | 文案已标注「预估」 |
| P2 | mysql2 `affectedRows` 与实际变更行数在未改值时可能不同 | 文案统一用「影响行数」 |
| P2 | 审计文件无轮转与大小上限 | 012 阶段处理 |
| P3 | 写审批依赖窗口存在；无窗口时 Agent 写工具直接拒绝 | 符合安全预期 |

## 结论

自动验证通过（typecheck / 83 项单测 / build）。P4-01 至 P4-07 需在真实 MySQL / Redis 上手工执行；执行前确认使用测试库或只读连接验证，避免误改生产数据。
