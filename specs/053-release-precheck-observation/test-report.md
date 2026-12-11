# 053 阶段测试报告（OPS-11 发布前检查与发布后观察）

## 环境

- 应用版本 0.1.0，Windows 开发机，Node 24
- D3 DinD：`127.0.0.1:22023`，基础镜像 `d3/busybox:local`
- 观察验收窗口：60 秒，采样间隔 5 秒

## 自动验证

| 项目 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run build` | 通过 |
| `npm test` | 826 passed / 64 skipped（890） |
| D3 集成 `OPS_TEST_D3=1 release.phase4.integration.test.ts` | 2/2 通过 |

新增/扩展单测：

- `release.model.test.ts`：观察窗口/间隔边界、URL 协议、关键字去重与数量/长度、旧配置归一、迁移说明、门禁汇总。
- `release.precheck.test.ts`：磁盘/内存停止/警告/人工分级、端口冲突区分其他项目与同项目重建、首次发布/镜像一致/镜像变化。
- `release.observation.test.ts`：通过判定、容器异常与错误率超限建议回滚、延迟/关键字/无采样建议人工、连续失败判定、关键字大小写不敏感。
- `release.service.test.ts`：观察启用时成功后启动观察、检查停止项拒绝执行、记录保存 precheck。
- `release-tool.test.ts`：`ops_release_observation` 只读返回门禁与观察结论。
- `release.repository.test.ts` / `release.artifact.test.ts` / `release.webhook.test.ts`：测试夹具补齐观察配置，验证仓储与 Webhook 兼容旧数据。

D3 真机集成覆盖：

- 其他容器占用 18081 时预检 `gate=stop`；移除占用后 `gate=manual`（迁移说明），检查项包含磁盘、内存、端口、Compose 差异、依赖、迁移。
- 发布成功并记录 precheck；观察窗口 60 秒 13 次采样全部正常，结果 `passed`、`recommendation=none`。
- 发布成功后停止项目容器，观察检测到容器异常并提前结束，结果 `failed`、`recommendation=rollback`。

## 界面走查（Electron + CDP + D3）

| 步骤 | 结果 |
|---|---|
| 应用编辑 | 新增「迁移步骤」说明与「发布后观察」区域；勾选启用后可配置窗口/间隔、HTTP 地址、错误率/延迟阈值与日志关键字；保存后回显一致 |
| 应用信息 | 展示「发布后观察 1 分钟」「已登记迁移步骤」 |
| 发布预览 | 「发布前检查」面板显示门禁徽标与 6 个检查项；迁移说明为「人工」，提示「存在需人工判断项，确认后将记录检查结果并继续发布」 |
| 执行发布 | 确认发布后成功；发布历史出现「检查待确认」与「观察中」标记 |
| 观察完成 | 观察窗口结束后记录显示「观察通过」；`releases.detail` 返回 13 条采样、`errorRatePercent=null`、`recommendation=none` |
| 清理 | 删除走查应用与 SSH 连接，清理 D3 `d3-ui-p4` 容器与 Compose 归档 |

## 验收对照

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| REL4-01 | 磁盘/内存阈值 | 通过（单测） | 低于停止阈值 blocked、低于警告阈值 warn、读取失败 manual |
| REL4-02 | 端口冲突 | 通过（单测 + D3） | 其他项目 18081 占用 gate=stop；同项目端口视为重建通过 |
| REL4-03 | 配置差异与依赖 | 通过（单测 + D3） | 首次发布/镜像一致 pass、变化 warn；HTTP 基线记录；仓库不可达 warn |
| REL4-04 | 迁移步骤 | 通过（单测 + 界面） | 登记迁移说明为 manual；未登记 pass |
| REL4-05 | 门禁执行 | 通过（单测 + D3） | stop 预览执行被拒绝；manual 可执行并保留检查记录 |
| REL4-06 | 观察通过 | 通过（D3 + 界面） | 13 次采样正常，passed/none |
| REL4-07 | 观察失败 | 通过（单测 + D3） | 停止容器后 failed/rollback；延迟与关键字建议人工 |
| REL4-08 | 停止条件 | 通过（单测 + D3） | 连续 3 次异常提前结束 |
| REL4-09 | 记录联动 | 通过（单测 + D3） | 普通/晋升/批量/Webhook 记录包含 precheck；成功发布含 observation |
| REL4-10 | 重启恢复 | 通过（单测） | running 观察改为 interrupted，结果未知 |
| REL4-11 | Webhook/Agent | 通过（单测） | GET status 返回 precheckGate 与观察摘要；Agent 只读工具返回门禁与结论 |
| REL4-12 | 构建回归 | 通过 | typecheck/build/826 项测试/D3 2/2/界面走查 |

## 限制

- 观察默认关闭，需在应用中启用；启用后每次成功发布异步执行，不阻塞发布收尾、Agent 等待与 Webhook 响应。
- 观察只使用目标机 Docker、HTTP 探针与容器最近 200 行日志；未接入 Prometheus/APM 或业务指标查询。
- HTTP 错误率按采样次数统计，非请求总量；延迟为成功探针平均值。
- 关键字命中可能包含误报，因此建议人工确认；容器异常与错误率超限才建议回滚。
- 观察窗口内不支持中途取消；进程退出后 running 观察标记为 interrupted，不自动续跑。
- 预检在部署预览后额外建立一次 SSH 连接；无法连接时返回 manual 而非 stop，避免掩盖部署阶段自身的连接错误。
- 走查应用与连接已删除，D3 容器与归档已清理；已删除应用对应的历史发布记录仍保留在 `releases.json` 中（界面不可见），未做破坏性清理。

## 结论

OPS-11 完成：发布前检查覆盖容量、端口、Compose 差异、依赖与迁移步骤并输出放行/停止/人工门禁；发布后观察覆盖容器状态、HTTP 成功率/延迟与错误日志关键字，支持观察窗口、连续失败停止条件、回滚/转人工建议与重启中断标记；普通发布、晋升、批量、Webhook 与发布记录、Webhook 状态查询、Agent 只读工具全链路可用。typecheck、build、826 项单测、D3 真机 2/2 与界面走查全部通过。
