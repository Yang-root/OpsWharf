# 052 阶段测试报告（INF-06 三期）

## 环境

- 应用版本 0.1.0，Windows 开发机，Node 24
- D3 DinD：`127.0.0.1:22023`，基础镜像 `d3/busybox:local`

## 自动验证

| 项目 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run build` | 通过 |
| `npm test` | 812 passed / 62 skipped（874） |
| D3 集成 `OPS_TEST_D3=1 release.phase3.integration.test.ts` | 2/2 通过 |

新增/扩展单测：

- `release.model.test.ts`：tag glob 白名单、批量参数与分组边界、工单默认值/过期/可用性、HMAC 签名与时间戳。
- `release.repository.test.ts`：工单与批量计划持久化、旧应用/旧记录补默认字段。
- `release.service.test.ts`：工单创建/批准/驳回/撤回/过期/核销、生产门禁与 tag 匹配、回滚免工单、制品 digest 记录与缺失拒绝、批量分组/跨环境/占用检查、批量成功、失败停止、失败继续、生产连接名确认。
- `release.artifact.test.ts`：未开启校验跳过、镜像存在记录 digest、缺失标记、仓库登录与拉取（密码走 stdin）、登录失败、执行前 digest 变化拒绝。
- `release.webhook.test.ts`：HMAC 缺签名拒绝/正确签名通过、远程模式强制密钥、回滚动作、GET 状态查询、生产 ticketId 透传。
- 并发修复：应用保存串行化；`json-file` rename 增加 Windows EPERM/EBUSY 重试，避免批量计划运行中写记录失败。

D3 真机集成覆盖：

- 两个测试应用按 2 个批次批量发布 v1，计划 succeeded，发布记录带 `planId`、`planBatchIndex` 与 `sha256` 镜像 digest，容器 `APP_TAG=v1`。
- 生产发布缺工单被拒绝；创建并批准工单后预检返回 `ticketId` 与 digest，执行成功并核销工单（`releaseId` 指向发布记录）。

## 界面走查（Electron + CDP 9222 + D3）

| 步骤 | 结果 |
|---|---|
| 发布中心 | 左侧底部出现「工单」「批量发布」「冻结窗口」「CI/CD」四个入口；应用信息展示 tag 白名单与制品校验状态 |
| 工单 | 弹窗创建生产工单（应用/镜像 tag/原因/有效期），提交后列表显示「待审批」；点击批准并确认后变为「已通过」，审批人留痕 |
| 批量发布 | 选择同环境两个应用、填写 tag、批次数 2 → 预览显示「批次 1 / 批次 2」；确认执行后计划 succeeded，两项均成功并显示发布记录 ID |
| 生产发布 | 镜像 tag v1 自动匹配已通过工单；预检展示工单与 digest；输入生产连接名后发布成功，历史出现「工单」「digest」标记 |
| CI/CD | 勾选启用与远程访问、输入 HMAC 密钥保存，提示「Webhook 已启用：0.0.0.0:3210」；HMAC 密钥显示为「已配置」 |
| Webhook 真机 | Node 以 HMAC-SHA256 + 时间戳调用：部署 v1 返回 succeeded/passed；`GET /api/release/status` 返回 succeeded；`action=rollback` 返回 succeeded 且 `rollbackOf` 指向上一发布；界面日志显示「发布/回滚 · 成功」 |
| 应用编辑 | 制品策略区域展示 tag 白名单、仓库地址/用户名/密码（留空保持）、自动拉取与 digest 校验开关，保存后回显一致 |
| 清理 | 删除 3 个走查应用与 2 个 SSH 连接、停用 Webhook 并清除 HMAC、清理走查发布记录/计划/工单/日志与 D3 容器归档 |

## 验收对照

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| REL3-01 | 批次计算 | 通过（单测） | count 5→[3,2]、percent 40%→[2,2,1]，边界校验 |
| REL3-02 | 批量执行 | 通过（D3 + 界面） | 计划 succeeded，记录 planId/batchIndex，容器 APP_TAG=v1 |
| REL3-03 | 失败停止 | 通过（单测） | 首项成功、次项失败、末项 skipped；关闭开关后继续执行 |
| REL3-04 | 工单流转 | 通过（单测 + 界面） | pending→approved→used，过期/驳回/撤回/核销正确 |
| REL3-05 | 生产工单门禁 | 通过（单测 + D3 + Webhook） | 缺工单、未批准、过期、tag 不匹配、已核销均拒绝 |
| REL3-06 | 工单核销 | 通过（D3） | 发布记录 ticketId 与工单 releaseId 双向对应；回滚不消耗 |
| REL3-07 | Webhook HMAC | 通过（单测 + 真机） | 缺签名 401，正确签名通过，旧时间戳拒绝 |
| REL3-08 | Webhook 远程开关 | 通过（单测 + 界面） | 远程模式无密钥保存失败；保存后监听 0.0.0.0 |
| REL3-09 | Webhook 回滚与查询 | 通过（真机 HTTP + 界面） | action=rollback succeeded；GET status 返回 succeeded |
| REL3-10 | tag 白名单 | 通过（单测） | 不匹配 tag 预检与建单均拒绝 |
| REL3-11 | 制品校验 | 通过（单测 + D3） | digest 记录；缺失拒绝；执行前变化拒绝；拉取走 stdin |
| REL3-12 | 构建与回归 | 通过 | typecheck/build/812 项测试/D3 2/2/界面走查 |

## 限制

- 批量发布只允许同一环境的应用，暂不支持中途取消；失败停止会跳过未开始项（含同批剩余项）。
- 审批在本机完成并留痕，不包含多用户身份认证；工单按应用 + 镜像 tag 绑定，有效期 1–168 小时。
- Webhook 远程模式依赖 HMAC 与网络边界，未内置限流；远程查询签名内容为 releaseId。
- 制品校验仅在应用开启 `verifyImages` 时连接目标机；digest 为镜像 ID，不包含签名验证；私有仓库仅支持账号密码。
- 批量发布不跨连接调度，灰度粒度是应用/批次，不含流量权重。

## 结论

INF-06 三期完成：批量/灰度发布、发布审批工单、Webhook 远程 HMAC/回滚/查询、镜像仓库与制品校验四项能力在服务端、IPC、界面与 Agent 工具全链路可用；typecheck、build、812 项单测、D3 真机 2/2 与界面走查全部通过。
