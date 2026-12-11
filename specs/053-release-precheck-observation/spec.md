# 053 发布前检查与发布后观察（OPS-11）

> 状态：待验收　　spec 编号：053　　对应待办：OPS-11
> 关联：[050 发布编排](../050-release-orchestration/spec.md)、[051 发布中心二期](../051-release-center-phase2/spec.md)、[052 发布中心三期](../052-release-center-phase3/spec.md)

## 1. 目标

在现有发布中心（应用发布、回滚、晋升、批量、Webhook）上补齐发布前后质量门禁：

1. **发布前检查**：在发布预览阶段连接目标机，检查磁盘、内存、端口占用、Compose 配置差异、依赖可达性与迁移步骤，输出「放行 / 停止 / 需人工判断」；停止项直接阻止执行，人工项在界面与审批详情中显式提示。
2. **发布后观察**：发布成功后按应用配置的观察窗口采集容器状态、HTTP 成功率与延迟、错误日志关键字；达标标记通过，不达标给出回滚或转人工建议，并按停止条件提前结束。
3. **发布记录联动**：检查与观察结果写入发布记录；普通发布、晋升、批量、Webhook 与自动回滚共用同一套记录结构；Webhook `GET status` 与 Agent 只读工具可查询。
4. **只读边界**：检查与观察只执行固定的只读命令；所有写操作仍走既有发布审批、工单与冻结窗口。

## 2. 范围

### 做

**发布前检查**

- 应用新增 `migrationNote`（可选，最多 500 字）用于登记迁移/回滚步骤；新增 `observation` 观察配置。
- 预览阶段执行检查项：

| 检查项 | 数据来源 | 判定 |
|---|---|---|
| 目标机磁盘 | `df -kP "$HOME"` | 可用 < 512MB 停止；< 1GB 警告；读取失败为人工 |
| 目标机内存 | `/proc/meminfo` MemAvailable | 可用 < 128MB 停止；< 256MB 警告；读取失败为人工 |
| 端口占用 | `docker ps -a` 端口与 Compose 预览端口 | 被其他项目/独立容器占用为停止；同项目重建为通过；读取失败为人工 |
| Compose 配置差异 | 当前项目运行镜像 vs 预览镜像 | 首次发布/镜像一致为通过；镜像变化为警告；不再重复校验 Compose 语法 |
| 依赖可达性 | HTTP 健康检查 URL、镜像仓库地址 | 2xx/3xx 通过并记录延迟基线；4xx/5xx 警告；不可达警告；未配置为通过 |
| 迁移步骤 | `migrationNote` | 未登记为通过；已登记为人工，需在预览中确认 |
| 回滚恢复 | 固定项 | 回滚为故障恢复动作，跳过检查并标记通过 |

- 检查结果结构：`gate`（allow / stop / manual）、`items`（pass / warn / blocked / manual）、`baseline`（HTTP 状态与延迟）、`checkedAt`、`durationMs`。
- 判定规则：存在 `blocked` → `stop`；否则存在 `manual` → `manual`；否则 `allow`。
- `prepareRelease`、`preparePromotion` 在部署预览后执行检查；批量发布逐项复用 `prepareRelease`，每项发布记录独立保存检查结果。
- `executeRelease` / 批量执行在启动前再次校验：`gate=stop` 直接拒绝；`manual` 允许执行但保留提示。
- Agent 审批详情与界面预览展示检查项；停止项禁用「确认发布」。

**发布后观察**

- 应用观察配置：
  - `enabled`（默认 false）
  - `windowSec`（60–1800，默认 300）
  - `intervalSec`（5–120，默认 15，且不大于窗口）
  - `httpUrl`（可选，留空时使用应用的 HTTP 健康检查 URL）
  - `maxErrorRatePercent`（0–100，默认 5）
  - `maxLatencyMs`（100–60000，默认 2000）
  - `errorKeywords`（最多 20 个，每个不超过 50 字，默认 ERROR / panic / Exception / OutOfMemory）
- 发布成功后异步启动观察，不阻塞发布收尾、Agent 等待与 Webhook 响应；发布记录 `observation.status=running`，界面轮询刷新。
- 每个采样：
  - `docker compose ps` 容器状态（running / exited 0 为正常，unhealthy、starting、异常退出为失败）
  - HTTP 探针（状态码与耗时），2xx/3xx 计成功；每次探针都计入尝试
  - 采样写入发布记录，最多保留 60 条
- 停止条件：连续 3 次采样容器异常或 HTTP 失败时提前结束观察并判定失败。
- 观察结束补充读取项目容器最近 200 行日志，按关键字匹配；匹配数 > 0 判定失败。
- 不达标判定与建议：
  - 容器异常或 HTTP 错误率超阈值 → `recommendation=rollback`
  - 仅延迟超阈值、日志关键字命中或采集失败 → `recommendation=manual`
  - 全部达标 → `status=passed`、`recommendation=none`
- 观察未启用时 `observation=null`；进程重启时 running 观察改为 `interrupted`，结果标记未知并建议人工确认。
- 发布记录新增 `precheck`、`observation`；Webhook `GET /api/release/status` 返回检查门禁与观察摘要；Agent 新增只读工具 `ops_release_observation`。

### 不做

- 自动回滚执行（仅给出建议，仍由用户或既有 `autoRollback` 开关决定）。
- Prometheus/APM 等外部指标接入；只使用目标机 Docker、HTTP 探针与容器日志。
- 业务指标自定义查询、告警平台联动、观察窗口中途取消。
- Kubernetes、流量权重与网关灰度。

## 3. 接口

```ts
type ReleasePrecheckStatus = 'pass' | 'warn' | 'blocked' | 'manual'
type ReleasePrecheckGate = 'allow' | 'stop' | 'manual'

interface ReleasePrecheckItem {
  id: string          // disk | memory | ports | compose | dependency | migration | recovery
  label: string
  status: ReleasePrecheckStatus
  detail: string
}
interface ReleasePrecheckResult {
  gate: ReleasePrecheckGate
  items: ReleasePrecheckItem[]
  baseline: { httpStatus: number | null; latencyMs: number | null } | null
  checkedAt: string
  durationMs: number
}

interface ReleaseObservationConfig {
  enabled: boolean
  windowSec: number
  intervalSec: number
  httpUrl: string
  maxErrorRatePercent: number
  maxLatencyMs: number
  errorKeywords: string[]
}

type ReleaseObservationStatus = 'running' | 'passed' | 'failed' | 'interrupted'
interface ReleaseObservationSample {
  at: string
  containersTotal: number
  containersRunning: number
  containersUnhealthy: number
  containersOk: boolean
  httpAttempted: boolean
  httpStatus: number | null
  latencyMs: number | null
  detail: string
}
interface ReleaseObservationResult {
  status: ReleaseObservationStatus
  config: ReleaseObservationConfig
  startedAt: string | null
  finishedAt: string | null
  samples: ReleaseObservationSample[]
  errorRatePercent: number | null
  latencyAvgMs: number | null
  latencyMaxMs: number | null
  errorLogHits: number
  errorLogMatches: { container: string; keyword: string; excerpt: string }[]
  warnings: string[]
  recommendation: 'none' | 'rollback' | 'manual'
  message: string
}

interface ReleaseApplicationInput {
  // 050–052 字段不变
  migrationNote?: string
  observation?: ReleaseObservationConfig
}
interface ReleaseApplication {
  // ...
  migrationNote: string
  observation: ReleaseObservationConfig
}

interface ReleasePreview {
  // ...
  precheck?: ReleasePrecheckResult
}
interface ReleaseRecord {
  // ...
  precheck?: ReleasePrecheckResult
  observation?: ReleaseObservationResult | null
}
```

IPC：不新增写接口；发布记录列表/详情直接返回检查与观察结果。

Webhook `GET /api/release/status` 响应新增：

```json
{
  "precheckGate": "allow",
  "observation": {
    "status": "passed",
    "recommendation": "none",
    "message": "观察通过：...",
    "errorRatePercent": 0,
    "latencyAvgMs": 12,
    "errorLogHits": 0
  }
}
```

Agent：新增 `ops_release_observation` 只读工具（按 `releaseId` 返回检查与观察详情）；`ops_release_list` / `ops_release_detail` / 审批详情补充检查门禁与观察摘要。

## 4. 安全

- 检查与观察只使用固定命令模板：`df -kP "$HOME"`、读取 `/proc/meminfo`、`docker ps`、`docker compose ps`、`docker logs --tail`、受限 HTTP 探针；不接受任意命令或参数。
- HTTP 探针仅允许 http/https，超时固定 5 秒；URL 来自应用配置或健康检查，不拼接其他用户输入。
- 日志只读取最近 200 行、每项目最多 5 个容器；匹配片段截断 200 字，不写入日志文件。
- 观察结果只记录容器名、服务名与指标，不记录环境变量值、Compose 全文、日志正文或凭据。
- 检查不通过（stop）不能通过 Agent 审批绕过；人工项（manual）在审批与界面中显式展示。
- 观察在应用进程中运行，退出后中断标记为未知，不宣称无人值守。

## 5. 验收

| 编号 | 用例 | 预期 |
|---|---|---|
| REL4-01 | 磁盘/内存阈值 | 低于停止阈值 gate=stop；低于警告阈值 warn；读取失败 manual |
| REL4-02 | 端口冲突 | 其他项目占用为 stop；同项目端口视为重建通过 |
| REL4-03 | 配置差异与依赖 | 镜像变化 warn；HTTP 基线记录；仓库不可达 warn |
| REL4-04 | 迁移步骤 | 登记 migrationNote 时 manual；未登记 pass |
| REL4-05 | 门禁执行 | stop 预览执行被拒绝；manual 可执行并保留提示 |
| REL4-06 | 观察通过 | 容器稳定、HTTP 成功率与延迟达标、无关键字命中 → passed |
| REL4-07 | 观察失败 | 容器异常/错误率超限 → failed 且建议回滚；延迟/关键字 → 建议人工 |
| REL4-08 | 停止条件 | 连续 3 次异常提前结束观察 |
| REL4-09 | 记录联动 | 普通/晋升/批量/Webhook 记录包含 precheck；成功发布含 observation |
| REL4-10 | 重启恢复 | running 观察改为 interrupted，结果未知 |
| REL4-11 | Webhook/Agent | GET status 返回观察摘要；Agent 只读工具可查询 |
| REL4-12 | 构建回归 | typecheck/build/test 通过，D3 覆盖检查、观察与门禁 |
