# 053 实施计划

## 分层

| 层 | 文件 | 内容 |
|---|---|---|
| 共享契约 | `src/shared/api.ts` | 检查项/门禁、观察配置/采样/结果、应用与记录字段 |
| 模型 | `src/main/services/release.model.ts` | 观察配置校验、迁移说明、检查门禁判定 |
| 检查服务 | `src/main/services/release.precheck.ts` | 目标机磁盘/内存/端口/配置差异/依赖/迁移检查与纯判定函数 |
| 观察服务 | `src/main/services/release.observation.ts` | 观察调度、容器/HTTP/日志采样、结果评估与停止条件 |
| 连接器 | `src/main/connectors/docker.connector.ts` | 带耗时的 HTTP 探针 |
| 仓储 | `src/main/models/release.repository.ts` | 旧应用/旧记录归一：observation、precheck、migrationNote |
| 服务 | `src/main/services/release.service.ts` | 预览执行检查、执行门禁、成功后启动观察、重启恢复 |
| Webhook | `src/main/services/release.webhook.ts` | GET status 返回检查门禁与观察摘要 |
| Agent | `src/main/ai/mcp/tools.ts` | `ops_release_observation`、摘要与审批详情 |
| 界面 | `src/renderer/src/components/releases/ReleaseCenterView.tsx` | 应用观察配置、迁移说明、预览检查项/门禁、记录观察状态 |

## 关键决策

- **检查放在预览之后**：复用 `prepareDeploy` 已校验的 Compose 结果（镜像/端口），再单独连接目标机采集容量与依赖；检查失败不抛异常，而是返回 `gate`，让界面与 Agent 展示「停止/人工」原因。
- **停止项才阻断**：磁盘/内存/端口为硬停止；镜像变化、依赖不可达、迁移说明为警告或人工，避免把正常发布误判为失败。
- **回滚跳过检查**：回滚是故障恢复动作，使用固定 `recovery` 通过项，不因容量/迁移说明阻塞恢复。
- **观察不阻塞发布收尾**：发布记录先落 succeeded，再异步观察并持续更新 `observation`；Agent/Webhook 可先返回发布结果，通过查询接口获取观察结论。
- **观察默认关闭**：避免既有应用与测试突然增加 SSH 负载；应用启用后才采集。
- **停止条件**：连续 3 次采样容器异常或 HTTP 失败提前结束；结束时按累计错误率、平均延迟、日志关键字综合判定。
- **采集失败不记正常**：无法连接、无法读取容器状态或没有任何采样时，观察判定失败并建议人工。
- **日志匹配只做提示**：关键字命中可能包含误报，因此建议人工而非直接建议回滚；容器异常与错误率超限才建议回滚。
- **兼容**：旧应用补 `migrationNote=''` 与默认观察配置；旧记录 `precheck`/`observation` 缺失保持 undefined，界面按未启用/未知展示。

## 测试

- `release.model.test.ts`：观察配置边界、关键字去重/长度、迁移说明、门禁判定。
- `release.precheck.test.ts`：磁盘/内存阈值、端口冲突（同项目/其他项目）、镜像变化、依赖结果、迁移项与 gate 汇总。
- `release.observation.test.ts`：通过/失败判定、错误率与延迟、关键字命中、无采样、连续失败停止条件、样本截断。
- `release.service.test.ts`：mock 检查与观察，验证 stop 拒绝执行、记录保存 precheck、成功后启动观察。
- D3 集成：`release.phase4.integration.test.ts` 覆盖预览检查、观察通过/失败（容器异常注入）与记录联动。
- Webhook 单测：status 响应包含检查门禁与观察摘要。
- 全量：`npm run test`、`npm run typecheck`、`npm run build`。
