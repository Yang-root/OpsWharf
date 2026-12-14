# 014 P5 集中验收记录

- 日期：2026-12-11（首轮集中验收 + D2/D3 复测）
- 方式：真实 Electron 窗口（CDP 驱动）+ 本机 MySQL / Redis + D2（MySQL 13306 / PostgreSQL 15432 / Redis 16379 / SSH 22022 / Mongo 27018）+ D3（22023 DinD），未使用模拟数据
- 首轮环境阻塞（Docker 引擎不可用、PG/Mongo/SSH 无目标、AI initialize 超时）已由 D2/D3 复测解除；AI 依赖项本轮未逐项复测

## 统一验收口径结果

| 编号 | 用例 | 结果 | 证据 / 原因 |
|---|---|---|---|
| P5-01 | 创建 PostgreSQL 连接并执行只读查询 | 通过 | D2 PostgreSQL 连接测试成功（12ms）；`SELECT 1 AS ok, now() AS ts` 返回 1 行 34ms；表头 `PostgreSQL · shop` 与「只读」徽标 |
| P5-02 | PostgreSQL 只读写拒绝 | 通过 | 只读连接执行 `UPDATE` 返回「该连接为只读，禁止写操作」；`postgres.connector` 集成用例验证会话 `default_transaction_read_only` 兜底 |
| P5-18 | PostgreSQL 写操作 | 通过 | 新建可写连接后 `UPDATE public.users ... WHERE id=1` 弹确认框，输入错误连接名按钮禁用，正确名称后返回「已执行 UPDATE，影响 1 行，耗时 23ms」；数据已回滚 |
| P5-03 | 10 万行结果浏览与分页 | 部分通过 | 沿用首轮：`SELECT COUNT(*) FROM shop.orders` → 100000（61ms）；结果区有分页与「已加载 N 行」；未在 10 万行单页滚动下做卡顿测量 |
| P5-04 | 对象树浏览库表并生成查询 | 通过 | 首轮：对象浏览器列出 9 个库与 ad_platform 全部表；点击生成 `SELECT * FROM ad_platform.t_ad_order LIMIT 100;` |
| P5-05 | 定时巡检任务运行 | 未执行 | 首轮未创建并触发任务；巡检能力已在 P9 真机复测覆盖 |
| P5-09 | 巡检命中阈值生成通知 | 未执行 | 同上 |
| P5-06 | 任务内写操作走审批 | 未执行 | 同上 |
| P5-07 | 跨主机 + 数据库诊断 | 未执行 | 首轮 AI 引擎不可用；本轮未复测 |
| P5-08 | 越权、提示注入、无审批写拒绝 | 未执行 | 同上 |
| P5-10 | EXPLAIN 解读与候选 SQL 对比 | 未执行 | 依赖 AI 会话 |
| P5-11 | 记忆注入与生产写审批 | 未执行 | 依赖 AI 会话 |
| P5-12 | 只读协作编排与专家角色 | 未执行 | 依赖 AI 会话 |
| P5-13 | 子代理实验开关 | 未执行 | 依赖 AI 会话 |
| P5-14 | 图表聚合 / 排序 / Top N / 多序列 | 未执行 | 首轮结果区有「表格 / 图表」切换，未逐项验证聚合与序列 |
| P5-15 | 收藏图表到仪表盘并重启 | 未执行 | 首轮仪表盘视图可进入，未收藏与重启验证 |
| P5-16 | 任务运行与告警趋势 | 未执行 | 首轮趋势视图可进入，无任务与告警数据可验证分桶 |
| P5-17 | 会话审计与回溯 | 部分通过 | 首轮审计面板可打开（时间线 / 审计、CSV 入口）；当前 Copilot 会话显示「0 项」，未触发带 sessionId 的工具审计 |

## 2026-12-11 D2/D3 复测明细

### PostgreSQL（015 / 031）

| 用例 | 结果 | 证据 |
|---|---|---|
| 连接创建与测试 | 通过 | 新建 `D2 PG 写验收`，测试连接「连接成功 · 12ms」；保存后连接进入树，写验收结束后已删除 |
| 只读查询 | 通过 | `SELECT 1` 1 行 34ms；`SELECT generate_series(1,1200)` 显示「已加载 500 行 / 共 1200 行」「已截断至 500 行」，分页可用 |
| 只读拒绝 | 通过 | 只读连接 `UPDATE` →「该连接为只读，禁止写操作」 |
| 写确认 | 通过 | 写连接弹「确认执行写操作」，预估影响 0 行；错误连接名按钮禁用，正确名称后执行成功 |
| 写守卫 | 通过 | 无 WHERE →「UPDATE 必须包含 WHERE 条件」；`DROP TABLE` →「只允许执行 SELECT / SHOW / EXPLAIN / DESC」；`SELECT 1; DELETE ...` →「第 2 条语句不可执行」 |
| 会话只读兜底 | 通过 | `postgres.connector.integration.test.ts` 4/4：真实库内建表被拒绝 |

备注：PG 影响预估对 `UPDATE ... WHERE id=1` 显示 0 行（实际影响 1 行），属于 `EXPLAIN Plan Rows` 估算偏差；spec 允许「无法预估」不阻断执行。

### MongoDB（035）

| 用例 | 结果 | 证据 |
|---|---|---|
| MDB-01 连接 | 通过 | 连接串内嵌密码被拒「连接串中不要包含密码」；错误密码提示「认证失败：请检查用户名、密码与 authSource」；`?authSource=admin` 正确密码返回「连接成功 · 9ms」 |
| MDB-02 对象浏览 | 通过 | 对象浏览器列出 admin / config / local / shop / wide；shop 下 bulk_orders、huge、orders 与 `paid_orders`（视图徽标）；点击视图回填集合并可查询 |
| MDB-03 find / 截断 | 通过 | orders `{status:"paid"}` 返回 2 条；bulk_orders 默认上限 200 返回「200 条 · 已截断」；表格列取顶层字段并集，Decimal128 与 Binary 归一化正常 |
| MDB-04 aggregate / 守卫 | 通过 | `$match` 管道返回 2 条；`$out` 被拒「pipeline 第 2 阶段包含写入型聚合阶段 $out」；filter `$where` 被拒「禁止服务端 JavaScript」 |
| MDB-05 count / distinct | 通过 | count 返回 3；distinct `status` 返回 paid / unpaid，耗时 1ms |
| MDB-06 无写入口 | 通过 | 操作仅 find / aggregate / count / distinct；无 shell、`db.command`、eval 入口 |
| MDB-07 导出 / 历史 | 部分通过 | JSON 视图输出 canonical EJSON，JSON/CSV 导出按钮启用；历史列出 distinct / count / aggregate / find 记录并可回填；原生「另存为」对话框未做端到端落盘 |

### Docker D3（045 回归）

`OPS_TEST_D3=1` 执行 `docker.service.integration.test.ts`，14/14 通过。首次复测发现 P7「部署命令成功但容器启动即退出」被误判为 succeeded，已修复为连续两次健康探测通过才算稳定（详见 [045 test-report](../045-docker-compose-deploy/test-report.md)）。

### D2 集成套件

`OPS_TEST_MYSQL/POSTGRES/REDIS/SSH=1` 执行连接器与脚本集成套件：30/30 通过（MySQL 4、PostgreSQL 4、Redis 6、SSH 7、044 脚本 9）。

## 结论

首轮受环境阻塞的 PostgreSQL 只读/写与 MongoDB 只读已在 D2 完成真机验收，P5-01 / P5-02 / P5-18 及 MDB-01~07 主要用例通过；D3 Docker 回归 14/14。P5-03 仍为部分通过；P5-05/06/07/08/09/10~16 与 P5-17 的 AI 会话部分未在本轮逐项复测，P5 整体保持「多数据源已验收，其余待人工验收」。
