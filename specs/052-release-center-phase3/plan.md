# 052 实施计划

## 分层

| 层 | 文件 | 内容 |
|---|---|---|
| 共享契约 | `src/shared/api.ts` | 工单、批量计划、制品校验、Webhook 远程/HMAC 类型与 IPC 声明 |
| 模型 | `src/main/services/release.model.ts` | 工单与批量参数校验、批次分组、tag glob、工单有效性、HMAC 签名 |
| 制品 | `src/main/services/release.artifact.ts` | 远端镜像 inspect/pull、login（stdin）、digest 解析与执行前比对 |
| 仓储 | `src/main/models/release.repository.ts` | 工单/计划读写与串行更新、旧应用补默认值、Webhook 配置兼容 |
| 服务 | `src/main/services/release.service.ts` | 工单 CRUD、生产门禁与核销、批量预检/执行、计划恢复、制品校验接入 |
| Webhook | `src/main/services/release.webhook.ts` | 远程监听、HMAC、action 路由、GET 状态、日志 |
| 控制器 | `src/main/controllers/release.controller.ts` | 工单/批量 IPC |
| 桥接 | `src/preload/index.ts` | `window.api.releases` 新方法 |
| Agent | `src/main/ai/mcp/tools.ts` | `ops_release_batch`、工单参数与只读摘要 |
| 界面 | `src/renderer/src/components/releases/ReleaseCenterView.tsx` | 批量发布、工单面板、Webhook 远程/HMAC、应用制品配置、记录标记 |

## 关键决策

- **批量 = 跨应用计划**：不改造单应用/单连接模型；计划项复用 `prepareRelease` + `executeRelease`，天然继承冻结、工单、生产确认与自动回滚。
- **批次分组**：count 模式按 `ceil(total / batchCount)` 均分；percent 模式按百分比向上取整，最后一组兜底；组内顺序即输入顺序。
- **失败策略**：顺序执行；某项失败后若 `stopOnFailure`，未开始项（含同批剩余）标记 skipped，计划失败；否则继续，最终有失败即计划失败。
- **工单**：状态由读取时惰性过期（approved 且超过 expiresAt → expired）；核销只在发布启动成功后进行；批量与 Webhook 复用同一校验函数。
- **制品校验**：仅在应用开启 `verifyImages` 时连接目标机检查，避免既有用户与测试被强制依赖 SSH；`registry.pull` 时先 login/pull；预览记录 digest，执行前二次 inspect 比对。
- **Webhook 远程**：仅当 `remoteEnabled` 时监听 `0.0.0.0`；配置了 HMAC 就强制签名（远程模式必须配置）；签名内容区分 POST（body）与 GET（releaseId）。
- **兼容**：旧应用缺少新字段时按 `tagPatterns=[]`、`registry=null`、`verifyImages=false`、`hasRegistrySecret=false` 归一；旧记录补 `planId=null` 等；旧 Webhook 配置补 `remoteEnabled=false`。

## 测试

- `release.model.test.ts`：tag glob、批次分组边界、工单状态/有效性、批量参数校验、HMAC 签名与时间戳。
- `release.repository.test.ts`：工单/计划读写与损坏数据过滤、旧应用/旧配置归一。
- `release.service.test.ts`：工单 CRUD 与过期、生产门禁、核销、批量成功/失败停止/继续、计划恢复、制品校验拒绝。
- `release.artifact.test.ts`：inspect 输出解析、缺失/拉取路径、digest 比对（mock SSH）。
- `release.webhook.test.ts`：HMAC 缺签名/错签名/旧时间戳、远程开关校验、rollback、GET status、生产工单。
- D3 集成：`release.phase3.integration.test.ts` 覆盖批量发布、工单门禁与镜像 digest 校验。
- 全量：`npm run test`、`npm run typecheck`、`npm run build`。
