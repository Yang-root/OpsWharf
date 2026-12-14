# 051 发布中心二期（INF-06 二期）

> 状态：待验收　　spec 编号：051　　对应待办：INF-06
> 关联：[050 发布编排](../050-release-orchestration/spec.md)、[045 Docker 受控部署](../045-docker-compose-deploy/spec.md)

## 1. 目标

在 050 首期（单环境发布、回滚、记录）之上补齐发布治理能力：

1. **多环境晋升**：同名应用在 local / test / prod 各注册一个，把低环境成功发布的制品（镜像 tag）晋升到高环境应用，重新预检并记录晋升链。
2. **失败自动回滚**：应用开启 `autoRollback` 后，发布失败且存在上一成功版本时自动回滚；自动回滚自身失败不再递归回滚。
3. **发布冻结窗口**：按环境 + 星期 + 时段配置冻结期，预检与执行双重校验，界面可编辑。
4. **CI/CD Webhook**：本地 HTTP 服务 + 令牌触发指定应用发布；默认仅非生产，生产需应用级显式授权，仍受冻结窗口约束，全程记录。

## 2. 范围

### 做

- 应用新增 `autoRollback`（失败自动回滚）与 `webhookProd`（允许生产 Webhook）开关，默认关闭。
- 发布记录新增 `promotionOf`（晋升来源发布）、`trigger`（ui / agent / webhook / auto）、`autoRollback` 标记；旧记录读取时补默认值。
- 晋升：源发布必须 succeeded，目标应用必须同名且环境更高（local < test < prod）；目标应用重新走 Compose 预检、生产确认与审批；记录 `promotionOf`。
- 自动回滚：在发布收尾失败时触发，仅当记录不是回滚、应用开关开启且有上一成功版本；回滚记录 `rollbackOf` 指向上一成功发布；冻结窗口同时约束自动回滚。
- 冻结窗口：存储 `release-freeze-windows.json`，支持跨午夜时段；预检、执行、晋升、Webhook、自动回滚统一校验。
- Webhook：仅监听 127.0.0.1，`POST /api/release/webhook`，`x-release-token` 常量时间比对；配置存储 `release-webhook.json`，触发日志 `release-webhook-logs.json`（最多 100 条）；生产应用必须开启 `webhookProd`；同应用有 running 发布时拒绝；同步等待发布结束返回结果。
- IPC/Preload：晋升目标/预检、冻结窗口增删改查、Webhook 配置/令牌重置/日志。
- Agent：新增 `ops_release_promote` 写工具（逐次审批）；只读工具补充晋升链与自动回滚信息。
- 界面：应用编辑开关、晋升入口与预览、冻结窗口管理弹窗、CI/CD 设置弹窗、发布历史来源标记。

### 不做

- 分批/灰度、流量权重、Kubernetes、镜像仓库推送与签名。
- 多目标并行发布、发布审批工单。
- Webhook 触发回滚/晋升（仅触发普通发布）。

## 3. 接口

```ts
type ReleaseTrigger = 'ui' | 'agent' | 'webhook' | 'auto'

interface ReleaseApplicationInput {
  // 050 字段不变
  autoRollback: boolean   // 失败自动回滚，默认 false
  webhookProd: boolean    // 允许 Webhook 触发生产发布，默认 false
}

interface ReleaseRecord {
  // 050 字段不变
  promotionOf: string | null   // 晋升来源发布 ID
  trigger: ReleaseTrigger
  autoRollback: boolean        // 该记录由失败自动回滚触发
}

interface ReleaseFreezeWindowInput {
  id?: string
  env: Environment
  weekdays: number[]      // 0=周日 … 6=周六
  startTime: string       // HH:mm，start > end 表示跨午夜
  endTime: string
  reason: string
  enabled: boolean
}
interface ReleaseFreezeWindow extends ReleaseFreezeWindowInput {
  id: string; createdAt: string; updatedAt: string
}

interface ReleasePromotionInput { sourceReleaseId: string; targetApplicationId: string }
interface ReleasePromotionTarget {
  application: ReleaseApplication
  sourceRelease: ReleaseRecord | null   // 源应用最近成功发布
  latest: ReleaseRecord | null          // 目标应用最近发布
}
interface ReleasePromotionPreview extends ReleasePreview {
  promotionOf: string
  sourceApplicationName: string
  sourceEnv: Environment
}

interface ReleaseWebhookConfig { enabled: boolean; port: number; token: string; updatedAt: string }
interface ReleaseWebhookLogEntry {
  at: string; applicationId: string; applicationName: string; env: Environment
  imageTag: string; result: 'success' | 'failed' | 'rejected'
  message: string; releaseId?: string
}
```

IPC 新增：`releases:promotionTargets`、`releases:preparePromotion`、`releases:freezeWindows`、`releases:saveFreezeWindow`、`releases:removeFreezeWindow`、`releases:webhookConfig`、`releases:saveWebhookConfig`、`releases:rotateWebhookToken`、`releases:webhookLogs`。

## 4. 安全

- 晋升只允许同名应用、单向升高环境；源发布必须成功；目标应用重新预检，不复用源环境部署内容。
- 自动回滚仅由发布收尾失败触发，禁止回滚记录再次触发；回滚失败只记录不重试。
- 冻结窗口在 prepare 与 execute 各校验一次，覆盖手动、Agent、Webhook、晋升与自动回滚。
- Webhook 令牌不出现在日志与响应中；请求体上限 16KB；仅监听回环地址；错误响应不区分“令牌不存在/错误”。
- 生产 Webhook 必须应用级 `webhookProd` 显式开启，并受冻结窗口约束。
- 审计记录触发来源；自动回滚审计 `autoRollback=true`。

## 5. 验收

| 编号 | 用例 | 预期 |
|---|---|---|
| REL2-01 | 多环境晋升 | 成功发布可晋升到更高环境同名应用，记录 promotionOf |
| REL2-02 | 晋升限制 | 非同名、降级、失败发布拒绝晋升 |
| REL2-03 | 失败自动回滚 | 开关开启时失败发布自动回滚，记录 rollbackOf 且不递归 |
| REL2-04 | 自动回滚关闭 | 开关关闭时失败仅记录失败 |
| REL2-05 | 冻结窗口 | 冻结时段内预检/执行/Webhook 被拒绝，跨午夜正确 |
| REL2-06 | Webhook 鉴权 | 无令牌/错误令牌 401，未启用 403 |
| REL2-07 | Webhook 生产授权 | 未开启 webhookProd 的生产应用拒绝 |
| REL2-08 | Webhook 发布 | 非生产应用触发后同步返回成功/失败结果并记录日志 |
| REL2-09 | Agent 晋升 | 无审批标识拒绝，审批后执行 |
| REL2-10 | 构建与回归 | typecheck/build/test 通过，D3 真机覆盖晋升与自动回滚 |
