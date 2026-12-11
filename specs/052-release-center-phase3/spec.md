# 052 发布中心三期（INF-06 三期）

> 状态：待验收　　spec 编号：052　　对应待办：INF-06
> 关联：[050 发布编排](../050-release-orchestration/spec.md)、[051 发布中心二期](../051-release-center-phase2/spec.md)、[045 Docker 受控部署](../045-docker-compose-deploy/spec.md)

## 1. 目标

在 051（晋升、自动回滚、冻结窗口、Webhook）之上补齐四类发布治理能力：

1. **批量/灰度发布**：把同环境多个已注册应用编成一个发布计划，按批次（批次数或百分比）顺序发布；批次内逐个应用执行，失败停止后续批次；记录计划、批次与每个应用的发布结果。
2. **发布审批工单**：申请、审批、执行分离；生产环境发布（普通发布、晋升、Webhook）必须关联已通过且未过期的工单，执行后工单核销；工单与审批链持久化并可在界面操作。
3. **Webhook 增强**：支持远程监听开关（默认关闭，开启必须配置 HMAC-SHA256 签名）、时间戳防重放、触发回滚、查询发布结果。
4. **镜像仓库与制品校验**：镜像 tag 白名单、私有仓库拉取凭据（safeStorage 加密）、发布前校验镜像存在并记录 digest，执行前再次校验 digest 未被替换。

## 2. 范围

### 做

**批量/灰度**

- 新增发布计划：`name`、`items`（应用 + 镜像 tag + 可选工单）、`batchMode`（count / percent）、`batchCount`（1–10）、`batchPercent`（10–100）、`intervalMs`（批次间观察窗口 0–600 秒）、`stopOnFailure`（默认 true）。
- 计划只允许同一环境的应用，应用不可重复，每项上限 20 个应用；一个应用同时只能有一个进行中的发布。
- 预检：解析应用、校验环境一致、校验冻结窗口、校验生产工单、计算批次分组；预览 60 秒内有效。
- 执行：后台顺序执行；每项内部复用现有 `prepareRelease` + `executeRelease`，等待发布结束；失败且 `stopOnFailure` 时把未开始项标记 `skipped`，计划置 `failed`；批次间等待 `intervalMs`。
- 发布记录新增 `planId`、`planBatchIndex`、`ticketId`、`imageDigests`；计划持久化 `release-plans.json`（最多 100 条）。
- 进程重启把 running 计划置为 failed，不自动续跑。

**审批工单**

- 工单字段：应用、镜像 tag（创建时固定）、原因、申请人、状态（pending / approved / rejected / used / expired / cancelled）、审批人、审批意见、审批时间、过期时间、核销发布 ID。
- 状态流转：创建 → pending；批准 → approved（默认 24 小时有效，可设 1–168 小时）；驳回 → rejected；撤回 → cancelled；执行消耗 → used；读取时超过过期时间 → expired。
- 生产发布约束：`prepareRelease`、`preparePromotion`、批量计划中的生产项、Webhook 生产发布必须携带匹配应用与镜像 tag 的 approved 工单；执行前再次校验并核销。回滚（含自动回滚）不要求工单。
- 工单持久化 `release-tickets.json`（最多 200 条）。

**Webhook 增强**

- 配置新增 `remoteEnabled`（默认 false）与 HMAC 密钥（存 secret.store，不返回明文，只返回 `hasHmacSecret`）。
- 远程监听：`remoteEnabled=false` 仅监听 `127.0.0.1`；为 true 监听 `0.0.0.0`，且必须已配置 HMAC 密钥，否则保存失败。
- 请求鉴权：`x-release-token` 常量时间比对；配置了 HMAC 时还要求 `x-release-signature: sha256=<hex>` 与 `x-release-timestamp`，签名内容 `${timestamp}.${body}`，时间戳偏差 ±300 秒。
- 动作：`action: "deploy"`（默认）或 `"rollback"`；回滚触发上一成功版本重新部署；生产动作仍需 `webhookProd` 与工单（部署）。
- 结果查询：`GET /api/release/status?releaseId=` 返回发布状态；远程模式同样要求 token + HMAC（签名内容 `${timestamp}.${releaseId}`）。
- 日志记录 action，最多 100 条。

**镜像仓库与制品校验**

- 应用新增：`tagPatterns`（glob 白名单，`*` / `?`，空表示不限制）、`registry`（url、username、pull）、`registryPassword`（仅写入，safeStorage 保存）、`verifyImages`（默认 false）。
- 预检（`verifyImages=true`）：连接目标机 `docker image inspect` 检查 Compose 中全部镜像；缺失且 registry.pull 开启时先 `docker login` + `docker pull` 再检查；记录每个镜像的 image ID digest 到预览；失败则拒绝发布。
- 执行前再次 inspect，与预检 digest 不一致时拒绝执行（防止预览与执行之间镜像被替换）；发布记录保存 digest 列表。
- tag 白名单在预检时校验，不匹配直接拒绝；不改变 Compose 正文。

### 不做

- Kubernetes、流量权重/网关灰度、镜像推送与签名（仅拉取与校验）。
- 多用户远程协作审批、外部工单系统对接（审批在本机完成并留痕）。
- 批量发布中途取消、批次级自动回滚（失败后仍走应用级自动回滚开关）。

## 3. 接口

```ts
type ReleaseTicketStatus = 'pending' | 'approved' | 'rejected' | 'used' | 'expired' | 'cancelled'

interface ReleaseTicketInput {
  applicationId: string
  imageTag: string
  reason: string
  requester?: string          // 默认「本机用户」
  validHours?: number         // 审批通过后的有效小时数，默认 24，1–168
}
interface ReleaseTicket {
  id: string
  applicationId: string
  applicationName: string
  env: Environment
  connectionId: string
  imageTag: string
  reason: string
  requester: string
  status: ReleaseTicketStatus
  approver: string
  reviewNote: string
  createdAt: string
  decidedAt: string | null
  expiresAt: string | null
  validHours: number
  releaseId: string | null
}
interface ReleaseTicketDecisionInput { ticketId: string; approver?: string; note?: string }

type ReleaseBatchMode = 'count' | 'percent'
interface ReleaseBatchItemInput { applicationId: string; imageTag: string; ticketId?: string }
interface ReleaseBatchInput {
  name: string
  items: ReleaseBatchItemInput[]
  batchMode: ReleaseBatchMode
  batchCount: number       // count 模式 1–10
  batchPercent: number     // percent 模式 10–100
  intervalMs: number       // 0–600000
  stopOnFailure: boolean
}
interface ReleaseBatchGroup { index: number; itemIndexes: number[] }
interface ReleaseBatchPreview {
  previewId: string
  expiresAt: string
  name: string
  env: Environment
  items: ReleaseBatchPreviewItem[]
  batches: ReleaseBatchGroup[]
  intervalMs: number
  stopOnFailure: boolean
  warnings: string[]
}
interface ReleaseBatchPreviewItem {
  applicationId: string
  applicationName: string
  env: Environment
  connectionId: string
  connectionName: string
  project: string
  imageTag: string
  batchIndex: number
  ticketId: string | null
}
interface ReleaseBatchExecuteInput {
  previewId: string
  /** 生产目标需逐字输入连接名，按 applicationId 索引 */
  confirmedNames?: Record<string, string>
  approvalId?: string
}
type ReleaseBatchItemStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
interface ReleaseBatchItemRecord {
  applicationId: string
  applicationName: string
  env: Environment
  connectionId: string
  imageTag: string
  batchIndex: number
  releaseId: string | null
  status: ReleaseBatchItemStatus
  message: string
}
interface ReleaseBatchRecord {
  id: string
  name: string
  env: Environment
  trigger: ReleaseTrigger
  status: 'running' | 'succeeded' | 'failed'
  stopOnFailure: boolean
  intervalMs: number
  batches: ReleaseBatchGroup[]
  items: ReleaseBatchItemRecord[]
  message: string
  createdAt: string
  startedAt: string
  finishedAt: string | null
}

interface ReleaseArtifactCheck {
  image: string
  digest: string | null
  status: 'found' | 'pulled' | 'missing' | 'skipped'
  detail: string
}
interface ReleaseRegistryConfig { url: string; username: string; pull: boolean }

interface ReleaseApplicationInput {
  // 050/051 字段不变
  tagPatterns?: string[]
  registry?: ReleaseRegistryConfig | null
  /** 仅写入；留空表示保持已有密码 */
  registryPassword?: string
  verifyImages?: boolean
}
interface ReleaseApplication {
  // ...
  tagPatterns: string[]
  registry: ReleaseRegistryConfig | null
  hasRegistrySecret: boolean
  verifyImages: boolean
}

interface ReleasePreview {
  // 050/051 字段不变
  ticketId: string | null
  artifactChecks: ReleaseArtifactCheck[]
}

interface ReleaseRecord {
  // 050/051 字段不变
  planId: string | null
  planBatchIndex: number | null
  ticketId: string | null
  imageDigests: { image: string; digest: string }[]
}

interface ReleaseWebhookConfig {
  enabled: boolean
  port: number
  token: string
  remoteEnabled: boolean
  hasHmacSecret: boolean
  updatedAt: string
}
interface ReleaseWebhookConfigInput {
  enabled: boolean
  port: number
  remoteEnabled: boolean
  /** 留空表示保持；传值则更新，长度至少 16 */
  hmacSecret?: string
  /** 清除 HMAC 密钥；远程模式开启时不允许 */
  clearHmacSecret?: boolean
}
```

IPC 新增：

- `releases:prepareBatch`、`releases:executeBatch`、`releases:batchList`、`releases:batchDetail`
- `releases:tickets`、`releases:createTicket`、`releases:approveTicket`、`releases:rejectTicket`、`releases:cancelTicket`
- `releases:prepare` / `releases:preparePromotion` 输入增加 `ticketId`。

Webhook：

- `POST /api/release/webhook`：`{ applicationId | name+env, imageTag, action?: 'deploy' | 'rollback', ticketId? }`
- `GET /api/release/status?releaseId=`：返回 `{ ok, releaseId, status, healthStatus, message, imageTag, deployVersion, planId }`

Agent：

- 新增 `ops_release_batch` 写工具（逐次审批），`ops_release_deploy` / `ops_release_promote` 增加 `ticketId` 参数；只读详情补充工单、批次与 digest。

## 4. 安全

- 工单只允许批准匹配的应用与镜像 tag；生产发布缺少、过期、已核销或不匹配的工单一律拒绝；执行前二次校验后核销。
- 回滚与自动回滚不消耗工单，避免故障恢复被审批阻塞。
- Webhook 远程模式默认关闭；开启必须 HMAC 密钥；签名使用常量时间比较；时间戳 ±300 秒防重放；令牌与密钥不写日志、不回传渲染层。
- 私有仓库密码只写入 safeStorage，不落 JSON、不返回渲染层；`docker login` 密码通过 stdin 传递，不进入命令行历史。
- 制品校验失败或 digest 与预检不一致时拒绝执行；digest 仅记录镜像 ID（`sha256:`），不记录仓库凭据。
- 批量计划仅允许同环境；每项仍复用单应用冻结、工单、生产连接名确认与 Agent 审批。
- 所有批量与工单操作写 AI 审计（source=agent/user，含 planId、batchIndex、ticketId）。

## 5. 验收

| 编号 | 用例 | 预期 |
|---|---|---|
| REL3-01 | 批次计算 | count 与 percent 模式正确分组，边界值校验 |
| REL3-02 | 批量执行 | 同环境多应用按批次执行，记录 planId/batchIndex，全部成功 |
| REL3-03 | 失败停止 | 某项失败后未开始项 skipped，计划 failed；关闭 stopOnFailure 继续 |
| REL3-04 | 工单流转 | 创建/批准/驳回/撤回/过期/核销状态正确 |
| REL3-05 | 生产工单门禁 | 生产发布缺工单、未批准、过期、tag 不匹配、已核销均拒绝 |
| REL3-06 | 工单核销 | 执行成功后工单 used 且记录 releaseId；回滚不消耗工单 |
| REL3-07 | Webhook HMAC | 开启 HMAC 后缺签名/错误签名/旧时间戳拒绝；正确签名通过 |
| REL3-08 | Webhook 远程开关 | 远程模式必须配置 HMAC，监听地址随开关变化 |
| REL3-09 | Webhook 回滚与查询 | action=rollback 触发回滚；GET status 返回发布结果 |
| REL3-10 | tag 白名单 | 不匹配 tag 的发布被拒绝 |
| REL3-11 | 制品校验 | 镜像缺失拒绝（或拉取后通过）；digest 记录；执行前 digest 变化拒绝 |
| REL3-12 | 构建与回归 | typecheck/build/test 通过，D3 真机覆盖批量、工单、Webhook 与镜像校验 |
