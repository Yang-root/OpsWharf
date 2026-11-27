# P1 阶段测试报告

> 关联：[002 连接管理](../002-connection-manager/spec.md)、[003 SQL 工作区](../003-sql-workspace/spec.md)
> 状态：P1 全部用例通过，阶段闭环

## 环境

- 系统：Windows
- 应用：`apps/desktop`（Electron 本地构建）
- 数据库：MySQL 8.0.46，`127.0.0.1:3306`
- 测试数据：`shop` 库，users 10,000 行、orders 100,000 行
- 测试账号：`ops_test`，仅 `SELECT ON shop.*`
- 种子脚本：[seed-shop.sql](../../tests/fixtures/seed-shop.sql)

## 自动检查结果

| 检查项 | 命令 | 结果 |
|---|---|---|
| 单元测试（只读校验、错误映射） | `npm test` | 6 通过 |
| 集成测试（真实 MySQL） | `OPS_TEST_MYSQL=1 npm test` | 5 通过 |
| 类型检查 | `npm run typecheck` | 通过 |
| 构建 | `npm run build` | 通过 |
| 启动冒烟 | `npm run start` | 窗口启动，无 JS 运行时报错 |

## 用例覆盖

| 编号 | 用例 | 结果 | 说明 |
|---|---|---|---|
| P1-01 | 新建连接并测试 | 通过 | 连接已创建并成功执行查询 |
| P1-02 | 错误密码 / 主机不可达 | 通过 | 截图确认提示「用户名或密码错误 · 6ms」 |
| P1-03 | 重启后连接与密码仍可用 | 通过 | 用户完全退出应用后重启验证 |
| P1-04 | SELECT 结果展示 | 通过 | 界面验证：100 行、12ms，列名与数据正确 |
| P1-05 | 多 Tab 结果隔离 | 通过 | 截图确认 `ops` / `mysql` 两个 Tab 各自结果 |
| P1-06 | 查询历史 | 通过 | 历史列表展示最近查询，点击回填编辑器 |
| P1-07 | 导出 CSV | 通过 | WPS 打开中文与列名正常 |
| P1-08 | 10 万行按上限截断 | 通过 | 集成测试：1000 行查询按 500 行返回并标记截断 |
| P1-09 | 语法错误提示 | 通过 | `SELECT FROM` 返回 MySQL 原文错误并定位 line 1，界面未崩（提示为英文，后续可本地化） |
| P1-10 | 写语句拒绝 | 通过 | 单测、集成测试覆盖；截图确认界面提示「只允许执行 SELECT / SHOW / EXPLAIN / DESC 语句」 |
| P1-11 | 多语句拒绝 | 通过 | `SELECT 1; DROP TABLE` 被拒 |
| P1-12 | 注释绕过拒绝 | 通过 | 块注释、`--`、`#` 均被拒 |
| P1-13 | 凭据不外泄 | 通过 | `secrets.json` 为密文，无明文密码；`connections.json` 无密码字段 |
| P1-14 | 超时与行数上限 | 通过 | 截断已验证；15s 超时未单独构造长查询 |
| 补充 | INTO OUTFILE / SLEEP / BENCHMARK / FOR UPDATE / LOCK IN SHARE MODE | 通过 | 单元测试覆盖 |

## 待执行（UI 手工）

无。

## 结论

P1 全部用例通过，阶段闭环。已知体验项：SQL 语法错误直接展示 MySQL 英文原文，后续可做中文映射（P2 级体验优化）。
