# 135 Agent 变更预演与幂等检查（135-agent-change-preview-idempotency）

> 状态：阶段一规格定稿版（已按用户拍板口径 Q1–Q6 及「灯塔」联审全部必改项 M135-1～M135-7、收口项 R135-1、2 项建议项、135+144 统一冻结管线与合入顺序完成闭合，**无残留待决项**；本阶段暂不编写业务代码、不创建 `test-report.md`）  
> 基线：`develop@2ee0572`（分支 `Yang-root/135-agent-change-preview-idempotency`）  
> 合入顺序：`118 → 135 → 144`（按顺序在 `EXPECTED_TOOL_ORDER` 末尾追加，最终总工具 **128**、写工具 **40**、前 **125 项（`0..124`）** 契约快照哈希零变化）  
> 规划依据：`261224 新功能开发计划` 第 2 节、A1 节、A11 节、第 5 节、第 6 节  
> 关联规格：[106 SSH 直连环境与 Docker 部署](../106-ssh-deployment-docker/spec.md)、[109 超级 SSH 智能体通用任务能力](../109-super-ssh-agent-core/spec.md)、[114 治理、可观测性与完整回归](../114-deployment-governance/spec.md)、[116 自适应输出与受控交付](../116-ai-adaptive-response/spec.md)、[117 SSH Agent 部署大模型](../117-ssh-llm-deploy/spec.md)、`118-server-health-monitoring`、`144-agent-risk-approval-card`（强耦合审批卡片）

---

## 1. 背景与目标

### 1.1 现状基线与暴露缺口

截至基线 `2ee0572`，OpsWharf 已注册 **125 个 MCP 工具**（含 **40 个写工具**，维护于 `apps/desktop/src/shared/contracts/write-tools.ts`；注：`261224` 草案正文曾笔误写为 39，以现网 `WRITE_TOOLS` 与 `deployment-governance.test.ts` 实测 40 个为准）。现网已具备多套局部计划/预检能力，但仍存在以下结构性缺口：

1. **预演入口与响应结构割裂**：
   - 两阶段工具（如 `ops_file_diff` / `ops_host_change_plan` / `ops_env_init_plan` / `ops_deploy_plan` / `ops_k8s_workload_plan` / `ops_lb_plan` / `ops_llm_plan` / `ops_module_preview`）各自返回异构结构；
   - 单阶段写工具（如 `ops_service_action`、`ops_docker_action`、`ops_ssh_run_script`、`ops_storage_cleanup`、`ops_mysql_write`、`ops_postgres_write`、`ops_redis_write`、`ops_create_inspection_plan`、`ops_k8s_scale_deployment`、`ops_k8s_update_image`）仅在写工具内部临近审批前调用 `prepare*` / `inspect*`，Agent 无法在**只读/草稿模式或免写审批前提下**统一做零副作用预演。
2. **幂等检查覆盖面极窄**：
   - 现网仅 `ops_sftp_write`（哈希一致）与 `ops_service_action`（`start` on `active` / `stop` on `inactive`）实现了免审批 `unchanged` 短路，且 `acp-outcome.ts` 的 `unchangedTarget()` 硬编码写死了这两个工具名、`acp-cycle.ts` 的 `finishUnchanged()` 也仅对 `ops_sftp_write` 置 `fileVerified = true`；
   - 容器启停、K8s 副本/镜像更新、主机单包安装/DNS 刷新、Docker 初始化、定时巡检计划创建、Redis `DEL` 不存在键等尚未形成统一 `noop`（`alreadySatisfied`）判定与短路闭环，容易触发无意义审批与重复变更。
3. **冲突检测非结构化、缺少只读锁探查与联动禁用统一口径**：
   - `deployment-lock.ts` 仅支持抢锁并抛 `DeploymentBusyError`，无只读状态查询接口；
   - 114 写工具联动禁用逻辑散落在 `ssh-guard.ts`、`deployment.tools.ts`、`lb.tools.ts`、`project.tools.ts`、`llm-deploy.tools.ts`、`modules/gateway.ts` 各处，尚未抽离共享纯函数；
   - 写工具在审批前因确定性冲突/治理禁用/硬红线被拒时，`acp-outcome.ts` 的 `reviewAcpEvents()` 会误叠加「缺少本次变更审批编号」造成告警噪音。
4. **审批摘要与三类哈希边界未统一对接 144**：
   - `AgentApprovalInput`、`AiApprovalRequest`、`AgentTaskApprovalRequest` 当前仅携带纯文本 `detail?: string`，缺少与 144 冻结共享的 `ChangePreviewSummary`；
   - `domainPlanHash`、`previewHash`、`taskPlanHash` 语义未严格区分，且 `agent-task.service.ts` 仅对等于任务计划哈希的 `planHash` 豁免手机号/身份证脱敏，未对 `/^[a-f0-9]{64}$/i` 的 `actionHash`/`planHash` 统一豁免。

### 1.2 核心目标

1. **统一结构化只读预演契约（`ChangePreview` / `ChangePreviewSummary`）**：覆盖目标主机/路径/修订摘要、拟执行脚本或文件内容、配置/文件/crontab/unit 差异（diff）、包版本变化、受影响服务、验证方式与回滚方式；严格只读、零副作用、免写审批、不消费既有 `planId`、不耗尽写预览池。
2. **统一现状幂等检查（`noop` / `alreadySatisfied`）**：预演及写执行前基于真实只读证据核查现状；期望状态已满足时直接报告「无需变更」，默认短路不触发写入与变更审批（不增 `force` 参数），且防模型谎称“已执行变更”。
3. **确定性冲突检测（`ChangeConflict[]`）与全量联动禁用收敛**：覆盖 8 类确定性冲突码，统一以共享纯函数 `resolveEffectiveDeniedTools(tool, params)` 覆盖 114 全量联动禁用；阻断性冲突在审批前即拦截并标记 `preApprovalBlocked`，彻底消除误导性“缺少本次变更审批编号”噪音。
4. **与 144 强耦合契约与防漂移（Anti-TOCTOU）**：冻结 `ChangePreviewSummary` 为 135 与 144 唯一共享预演契约，抽离独立纯组件 `ChangePreviewBlock.tsx` 供旧弹窗与 144 权限卡片共用；明确三哈希分工（`domainPlanHash` / `previewHash` / `taskPlanHash`）与 7 步统一冻结管线。
5. **安全、脱敏与前 125 项工具契约保护**：所有预演输出强制脱敏（`maskSensitive` + `sshEvidence`）、标记不可信数据（`untrusted: true`）并受字节硬上限约束；严格保持 **前 125 项（`0..124`）** MCP 工具名称、描述、参数模式与契约快照哈希零变更。

---

## 2. 范围（做 / 不做）

### 做

- 冻结共享契约 `apps/desktop/src/shared/contracts/change-preview.ts`（`ChangePreview`、`ChangePreviewSummary`（含 `source`、`previewHash`、统一冲突级别 `'blocking' | 'warning'`）、`ChangeNoopReceipt`、`ChangeConflict`、`ChangeIdempotencyCheck`、`ChangeDiffItem`、`ChangePackageDelta`、`ChangeAffectedService`、`ChangeVerificationPlan`、`ChangeRollbackPlan`），并由 `shared/api.ts` 导出。
- 统一在 `AiApprovalRequest`（`shared/contracts/ai.ts`）、`AgentTaskApprovalRequest`（`shared/contracts/agent-task.ts`）与 `AgentApprovalInput`（`main/ai/mcp/tools/context.ts`）引用纯可选字段 `preview?: ChangePreviewSummary`（向后兼容，无新 IPC 通道）。
- 在 `AgentTaskEventPayloads['tool_result']`（`shared/contracts/agent-task.ts`）新增可选字段 `preApprovalBlocked?: 'conflict' | 'policy_denied' | 'hard_blocked'`；更新 `acp-outcome.ts` 仅在 `!result.ok && preApprovalBlocked` 时豁免审批号报错（`result.ok === true && write && !approvalId` 永不豁免）。
- 抽离共享纯函数 `resolveEffectiveDeniedTools(tool, params, options?)`（`main/ai/governance.model.ts`），统一覆盖 114 全量联动禁用规则，供 135 预演 `policy_denied` 判定与既有写工具/144 共用。
- 在 `deployment-lock.ts` 增加纯只读锁状态查询 `getDeploymentLockStatus(connectionId)`；为既有私有计划池增加只读 `peekPlan`（不消费、不续期）及单阶段只读无状态探查/即时释放机制。
- 新增主进程纯模型与编排服务：`change-preview.model.ts` 与 `change-preview.service.ts`（含三哈希计算与双绑定校验、内存短期预演票据池、全连接范围与修订强校验、8 类冲突管线、锁内 `verifyBeforeCommit` 防漂移核验）。
- 新增 **1 个只读 MCP 工具 `ops_change_preview`**，按合入顺序 `118 → 135 → 144` 追加至 `EXPECTED_TOOL_ORDER` 末尾（独立 135 分支相对 `2ee0572` 为 `125 → 126`，合入 118 后为 `127 → 128`；写工具数保持 **40** 不变；前 **125 项（`0..124`）** 契约快照零变更）。
- 一期全量覆盖现网 **40 个写工具**（Tier 1：22 个深度适配器 + Tier 2：18 个既有 plan/prepare 摘要包装），写路径自动接入预演、`noop` 短路、冲突拦截与锁内防漂移核验；`acp-cycle.ts` 的 `finishUnchanged` 扩展覆盖 `ops_sftp_write`、`ops_file_apply`、`ops_file_restore`。
- `agent-task.service.ts` 对 `/^[a-f0-9]{64}$/i` 的 `actionHash` / `planHash` 豁免手机号/身份证脱敏；`cross-module.ts` 将「预演 / dry-run」（不伴随「并执行 / 然后执行」）纳入 `readOnlyLocked` 并补充预演/幂等提示词纪律。
- 抽离独立纯渲染组件 `apps/desktop/src/renderer/src/components/ai/ChangePreviewBlock.tsx`，在现有 `ApprovalDialog.tsx` 中嵌入展示（无 `preview` 时完全回退原 `detail`），供 144 对话内权限卡片直接复用。

### 不做

- **不新增独立模块、独立页面、大屏、审批策略设置页或独立预演管理视图**；不新增任何 IPC 通道。
- **不提前实现 144 的专属能力**：不做 AI 风险评分调用、不做对话内新权限卡片外框、不做「本次对话允许」会话级记住授权、不做 121 通用脚本黑名单放开。
- **不做 MySQL/PostgreSQL SQL 改写或行级 `noop` 判定**（按 Q6 保守口径）；Redis 仅限 `DEL` 键不存在做精确 `noop`。
- **不新增 `force` 强制覆写参数**（按 Q5 拍板口径）。
- **不实现后续专用服务器写工具本体**（`119` 下载安装、`120` 主机 cron、`122` 证书管理、`123` systemd unit 等，仅预留契约字段供其直接复用）。
- **不向 Copilot 开放任何 MCP 工具**；不放宽任何写审批、生产二次确认或 114 写工具治理禁用策略；不做拓扑 B。
- **严禁修改前 125 项（`0..124`）MCP 工具的 `description` / `inputSchema` / 顺序 / 哈希**。
- **本阶段不编写业务代码、不创建 `test-report.md`**（留给船检验收产出）。

---

## 3. 用户故事

1. **只读预演免审批且不误解为写意图**：用户在对话中说「帮我预演（dry-run）把 prod-web 的 `nginx.service` 停掉 / 修改 `~/app/config.yaml` / 更新 K8s 镜像为 `v2.1.0`」，`cross-module.ts` 识别为 `readOnlyLocked`（未伴随「并执行/然后执行」），Agent 调用只读 `ops_change_preview`，零副作用采集现状并返回结构化差异、影响服务、冲突项、验证与回滚方案，既不触发写审批也不消费已有 `planId`。
2. **现状已满足默认短路（幂等 `noop`）**：用户要求「启动 `nginx.service`」「写入相同内容至 `~/cfg.json`」「把 Deployment `api` 副本调为当前值」或「`DEL` 一个已不存在的 Redis 键」，系统凭本轮真实只读 `evidenceRef` 精确确认现状已满足，直接短路返回 `ChangeNoopReceipt`（不弹审批、不执行写入，且防模型宣称“已执行变更”）。
3. **确定性冲突与联动禁用提前拦截且无噪音**：存在重名计划、端口冲突、非归属/受保护文件路径冲突、连接修订变化、主机锁占用、资源漂移、或目标工具（含 114 联动禁用工具）被本地治理策略禁用时，预演明确输出结构化冲突码与建议；写路径在审批前直接阻断并记录 `preApprovalBlocked`，不弹审批、不误报「缺少本次变更审批编号」。
4. **预演即执行（三哈希清晰、防 TOCTOU、144 无缝复用）**：用户在审批弹窗（135 `ChangePreviewBlock.tsx`）或未来 144 对话内权限卡片中审阅的预演摘要与绑定的 `planHash` / `previewHash` / `actionHash` 严格同源；审批等待期间若远端基线或连接修订漂移，锁内 `verifyBeforeCommit` 立即阻断写入。
5. **敏感信息零泄露且哈希不被误脱敏**：预演与审批摘要中的凭据/Token/私钥全量脱敏并隔离提示注入；同时 64 位十六进制 SHA-256 `actionHash`/`planHash` 在事件落盘时不被手机号/身份证正则误打码。

---

## 4. 统一 `dryRun` 预演契约与写工具纳入范围

### 4.1 架构策略：只读统一工具 + 写路径内嵌预演（Q1 方案 A）

1. **对外统一只读预演入口 `ops_change_preview`（`write: false`）**：
   - 按合入顺序 `118 → 135 → 144` 追加至 `EXPECTED_TOOL_ORDER` 末尾：在当前独立 135 分支（基于 `develop@2ee0572`）为索引 `125`（总工具 `125 → 126`），合入 118 后位于末尾（最终总工具 **128**、写工具 **40**），**前 125 项（`0..124`）契约快照哈希零变化**；
   - 在 `read_only`、`draft`、`change` 三种模式下均可调用，**绝对零副作用、免写审批、不消费任何已有 `planId`、不续期私有计划池、不耗尽写预览池**；
   - 服务入口按目标工具白名单提取**全部关联 `connectionId`**（单连接与多连接工具均全覆盖），逐一强校验 `assertInScope` + `scopeRevision` 与 `signal && !signal.aborted`，并以主 `connectionId` 与预演元数据写入审计。
2. **写工具执行路径自动集成（不改动前 125 项入参 schema）**：
   - 纳入一期的写工具按「135 + 144 统一 7 步冻结管线」（见 `plan.md` §3.1）在 `guardedWrite` 内进入审批前自动调用 `changePreviewService.resolveOrPreviewForWrite(...)`；
   - 同任务内单阶段写工具按 `(taskId, tool, connectionId, canonicalParamsHash)` 自动匹配最新有效预演；两阶段写工具按 `peekPlan` 校验既有 `domainPlanHash` 并附带 `previewHash` 双绑定；
   - 命中 `noop` → 免审批短路返回 `ChangeNoopReceipt`；
   - 命中阻断性 `conflict` → 审批前直接抛出结构化冲突错误，标记 `preApprovalBlocked: 'conflict' | 'policy_denied'`；
   - 命中 `ready` → 注入 `ChangePreviewSummary` 与权威哈希进入审批，审批通过并持锁后强制执行 `verifyBeforeCommit(...)`。
3. **未来新写工具标准协议（119～127+）**：直接实现 `ChangePreviewAdapter` 即可原生接入全套预演、幂等、冲突、144 审批卡片与 TOCTOU 保护。

### 4.2 现网 40 个写工具一期纳入矩阵

| 分层 | 工具数 | 覆盖工具清单 | 一期能力深度 |
|---|---:|---|---|
| **Tier 1：一期核心深度适配器** | **22** | **主机文件/脚本/维护（7）**：`ops_sftp_write`、`ops_file_apply`、`ops_file_restore`、`ops_host_change_apply`、`ops_service_action`、`ops_ssh_run_script`、`ops_storage_cleanup`<br>**Docker / Compose（5）**：`ops_docker_action`、`ops_env_init_apply`、`ops_docker_deploy`、`ops_deploy_execute`、`ops_deploy_rollback`<br>**定时巡检计划（1）**：`ops_create_inspection_plan`<br>**数据库与缓存（3）**：`ops_mysql_write`、`ops_postgres_write`、`ops_redis_write`<br>**Kubernetes（3）**：`ops_k8s_scale_deployment`、`ops_k8s_update_image`、`ops_k8s_workload_apply`<br>**大模型部署（2）**：`ops_llm_apply`、`ops_llm_stop`<br>**模块桥接（1）**：`ops_module_apply` | 全部支持通过 `ops_change_preview` 只读预演 + 写路径自动接入；提供结构化 `diffs` / `packageChanges` / `affectedServices` / `verification` / `rollback`、8 类确定性冲突码、§6.1 精确幂等短路、以及双绑定哈希与锁内 TOCTOU 校验 |
| **Tier 2：既有 `*_plan` / `prepare*` 统一摘要包装** | **18** | **K8s 集群/恢复（4）**：`ops_k8s_cluster_create`、`ops_k8s_cluster_import`、`ops_k8s_workload_rollback`、`ops_k8s_rollback_deployment`<br>**项目发布（2）**：`ops_project_release_execute`、`ops_project_release_rollback`<br>**负载均衡（3）**：`ops_lb_apply`、`ops_lb_adjust`、`ops_lb_rollback`<br>**应用发布（4）**：`ops_release_deploy`、`ops_release_promote`、`ops_release_rollback`、`ops_release_batch`<br>**手册与故障（2）**：`ops_runbook_run`、`ops_fault_recover`<br>**大模型恢复/卸载/接入（3）**：`ops_llm_rollback`、`ops_llm_uninstall`、`ops_llm_register_provider` | 写路径审批前复用既有 `*_plan` / `prepare*` 产出统一映射为 `ChangePreviewSummary`（标注 `source: 'tool_preview'` 或 `'dry_run_135'`）注入审批弹窗/144 卡片并透传哈希；同步归一化通用冲突（含全量 114 联动 `policy_denied`、`revision_mismatch`、`lock_busy`、`name_conflict`、`precondition_failed`）；其中 `ops_llm_uninstall`（已卸载）、`ops_k8s_cluster_import`（已同配置纳管）与 `ops_llm_register_provider`（重名非受管提供商冲突）一期同步提供结构化判定 |
| **远期扩展（119～127+）** | 随 spec 增量 | `119` 包安装、`120` 主机 cron、`121` 脚本风险分级、`122` 文件/配置/证书、`123` systemd、`125` 用户/防火墙、`126` 备份恢复、`127` DB DDL/Mongo 写 | 直接实现 `ChangePreviewAdapter`，原生填充 `diffs(kind='crontab'\|'systemd_unit'\|'config')` 与 `packageChanges` |

---

## 5. 接口契约（Shared Types / MCP 工具 / 144 强耦合协议）

### 5.1 冻结共享契约（`apps/desktop/src/shared/contracts/change-preview.ts`，M135-1）

以下契约为 **135 与 144 唯一共享预演契约**，经 `apps/desktop/src/shared/api.ts` 统一导出，严格遵守 TypeScript `strict: true`（零 `any`）：

```ts
import type { Environment } from './connections'

export type ChangePreviewStatus = 'ready' | 'noop' | 'conflict'

/** 135 与 144 统一冲突严重级别枚举 */
export type ChangeConflictSeverity = 'blocking' | 'warning'

/** 预演摘要来源标识：135 统一预演引擎 vs 既有工具原生预览包装 */
export type ChangePreviewSource = 'dry_run_135' | 'tool_preview'

export type ChangeResourceType =
  | 'host_file'
  | 'host_script'
  | 'host_service'
  | 'host_package'
  | 'host_cron'
  | 'host_storage'
  | 'docker_container'
  | 'docker_compose'
  | 'docker_env'
  | 'k8s_cluster'
  | 'k8s_workload'
  | 'database_sql'
  | 'redis_key'
  | 'inspection_plan'
  | 'llm_service'
  | 'load_balancer'
  | 'release_app'
  | 'module_config'
  | 'runbook'

export interface ChangeTargetRef {
  connectionId?: string
  connectionName?: string
  env?: Environment
  /** 对外展示用修订前 12 位十六进制摘要（服务端内部保留完整 fullTargetRevision 做严格比对） */
  targetRevision?: string
  resourceType: ChangeResourceType
  /** 已脱敏的资源标识（路径 / 服务单元 / 容器 / 项目名 / 计划名等） */
  resourceId?: string
  /** 涉及路径清单（最多 20 项） */
  paths?: string[]
  workdir?: string
  executeUser?: string
}

export type ChangeDiffKind =
  | 'file'
  | 'config'
  | 'crontab'
  | 'systemd_unit'
  | 'compose'
  | 'manifest'
  | 'script'
  | 'sql'
  | 'redis'
  | 'schedule'
  | 'module'

export interface ChangeDiffItem {
  kind: ChangeDiffKind
  target: string
  operation: 'create' | 'update' | 'delete' | 'replace' | 'execute' | 'unchanged'
  beforeHash?: string
  afterHash?: string
  /** 拟执行脚本/SQL/文件内容预览（已脱敏，完整预演 ≤ 8 KiB / 摘要 ≤ 4 KiB） */
  contentPreview?: string
  /** 统一差异文本（已脱敏，完整预演 ≤ 8 KiB / 摘要 ≤ 4 KiB） */
  unifiedDiff?: string
  truncated: boolean
  /** 含远端采集内容时恒为 true，防提示注入 */
  untrusted: true
}

export interface ChangePackageDelta {
  manager: 'apt' | 'dnf' | 'yum' | 'pip' | 'npm' | 'docker_image' | 'model' | 'binary' | 'other'
  name: string
  action: 'install' | 'upgrade' | 'downgrade' | 'remove' | 'keep'
  currentVersion?: string | null
  targetVersion?: string | null
}

export interface ChangeAffectedService {
  name: string
  kind: 'systemd' | 'container' | 'k8s_deployment' | 'database' | 'proxy' | 'llm' | 'scheduler'
  currentState?: string
  expectedImpact: 'none' | 'reload' | 'restart' | 'recreate' | 'stop' | 'scale' | 'config_change'
  mayInterruptTraffic: boolean
}

export interface ChangeIdempotencyCheck {
  checked: boolean
  alreadySatisfied: boolean
  /** 仅 exact 且有真实只读 evidenceRef 才允许 alreadySatisfied=true */
  confidence: 'exact' | 'estimated' | 'not_applicable'
  reason: string
  /** 现状基线指纹（用于审批后锁内 TOCTOU 复核） */
  observedDigest?: string
  /** 期望状态指纹 */
  expectedDigest?: string
  evidenceRef?: string
}

export type ChangeConflictCode =
  | 'name_conflict'
  | 'port_conflict'
  | 'file_conflict'
  | 'revision_mismatch'
  | 'lock_busy'
  | 'precondition_failed'
  | 'resource_drift'
  | 'policy_denied'

export interface ChangeConflict {
  code: ChangeConflictCode
  severity: ChangeConflictSeverity
  target?: string
  message: string
  suggestion: string
}

export interface ChangeVerificationPlan {
  mode: 'automated' | 'manual' | 'none'
  checks: string[]
  timeoutSec?: number
}

export interface ChangeRollbackPlan {
  supported: boolean
  automatic: boolean
  backupWillBeCreated: boolean
  summary: string
  manualSteps?: string[]
}

/** 统一只读预演完整响应（总序列化字节 ≤ 32 KiB） */
export interface ChangePreview {
  version: 1
  previewId: string
  /** 两阶段工具恒等于 domainPlanHash；单阶段工具恒等于 previewHash（64 位小写 hex） */
  planHash: string
  /** 135 规范化双绑定哈希（含目标完整修订、规范参数、现状基线与期望态摘要，64 位小写 hex） */
  previewHash: string
  /** 若复用了既有两阶段计划（如 ops_deploy_plan/ops_llm_plan/ops_file_diff），记录其 planId */
  domainPlanId?: string
  source: ChangePreviewSource
  tool: string
  operationKind: 'edit' | 'execute' | 'delete'
  dryRun: true
  sideEffectFree: true
  status: ChangePreviewStatus
  createdAt: number
  expiresAt: number
  target: ChangeTargetRef
  /** 自然语言意图摘要（≤ 200 字，供 144 权限卡片直接消费） */
  intentSummary: string
  changes: string[]
  diffs: ChangeDiffItem[]
  packageChanges: ChangePackageDelta[]
  affectedServices: ChangeAffectedService[]
  idempotency: ChangeIdempotencyCheck
  conflicts: ChangeConflict[]
  verification: ChangeVerificationPlan
  rollback: ChangeRollbackPlan
  warnings: string[]
  /** 独立只读预演恒为 preview:<uuid> */
  evidenceRef: string
  truncated: boolean
  untrusted: true
}

/**
 * 135 与 144 唯一冻结共享审批预演摘要（总序列化字节 ≤ 16 KiB）。
 * 由 AiApprovalRequest、AgentTaskApprovalRequest、AgentApprovalInput 统一引用，
 * 并由独立纯组件 ChangePreviewBlock.tsx 渲染。
 */
export interface ChangePreviewSummary {
  previewId: string
  /** 审批主绑定哈希：两阶段工具 === domainPlanHash；单阶段工具 === previewHash */
  planHash: string
  /** 含基线摘要的完整双绑定哈希（两阶段工具用于双绑定校核；单阶段工具等于 planHash） */
  previewHash?: string
  source?: ChangePreviewSource
  tool: string
  status: 'ready'
  intentSummary: string
  target: ChangeTargetRef
  changes: string[]
  diffs: ChangeDiffItem[]
  packageChanges: ChangePackageDelta[]
  affectedServices: ChangeAffectedService[]
  /** 冲突提示列表（统一类型 ChangeConflict[]，覆盖 'blocking' | 'warning'；进入审批时 status==='ready' 仅含非阻断 warning） */
  conflicts?: ChangeConflict[]
  warnings: string[]
  verification: ChangeVerificationPlan
  rollback: ChangeRollbackPlan
  evidenceRef: string
  expiresAt: number
}

/** 写工具命中现状已满足时的统一免变更回执 */
export interface ChangeNoopReceipt {
  status: 'unchanged'
  alreadySatisfied: true
  noop: true
  ok: true
  verified: true
  tool: string
  connectionId?: string
  target?: string
  evidenceRef: string
  planHash: string
  previewHash: string
  message: string
  idempotency: ChangeIdempotencyCheck
}
```

### 5.2 MCP 工具契约：`ops_change_preview`（只读，`write: false`，M135-3）

- **注册位置**：追加至 `EXPECTED_TOOL_ORDER` 末尾（`DOMAIN_FACTORIES` 新增 `{ domain: 'changePreview', create: createChangePreviewTools }`），**绝不修改前 125 项（`0..124`）**。
- **读写属性**：只读工具（`write` 为 `undefined` / `false`），不加入 `WRITE_TOOLS`，不受 `taskWriteBlock` 阻断，不触发写审批。
- **输入模式（`additionalProperties: false`）**：
  - `tool`（必填，枚举：一期支持预演的写工具名白名单，拒绝未知名称与只读工具）；
  - `params`（必填，JSON 对象：按目标写工具既有参数白名单校验，禁止传入 `revision`、凭据、私钥、明文 Token 或未声明字段）。
- **多连接范围强校验与审计（M135-3）**：
  - 服务入口按目标工具白名单提取**全部关联连接 ID**（覆盖 `connectionId`、`connectionIds[]`、`backends[].connectionId`、应用/发布/故障/模块目标解析出的全部 `connectionId`），对每一个连接强制执行 `assertInScope(options.scope(), id)` 与 `scopeRevision(id)` 核验，同时校验 `signal && !signal.aborted`；
  - `evidenceRef` 统一签发 `preview:<uuid>` 格式；
  - `context.ts` 中 `ops_change_preview` 入参审计先置 `'{}'`，完成后写入主 `connectionId`（取提取出的首个/主目标连接）及元数据 `{ targetTool, previewId, planHash, previewHash, status, alreadySatisfied, conflictCount, evidenceRef }`，绝不落原始 SQL/脚本/文件内容。
- **返回**：脱敏、截断后的 `ChangePreview` 对象（`dryRun: true`、`sideEffectFree: true`、`untrusted: true`）。

### 5.3 三哈希分工与 144 强耦合协议（Q2 + M135-1 + M135-2）

1. **三类哈希清晰分工（严禁混用）**：
   | 哈希名称 | 归属层级 | 计算口径与职责 |
   |---|---|---|
   | `domainPlanHash` | 既有两阶段领域服务（`deploy` / `llm` / `file_diff` / `host_change` / `k8s` / `lb` / `project_release` / `module`） | 由既有领域计划服务生成的 64 位小写 SHA-256，对应 `planId`；两阶段写工具在 `ChangePreview` 中保持 **`preview.planHash === domainPlanHash`**，确保既有两阶段工具契约与测试零破坏。 |
   | `previewHash` | 135 统一预演服务（`computeChangePlanHash`） | `sha256(canonicalJson({ schemaVersion: 1, tool, connectionId, fullTargetRevision, normalizedParams, observedBaselineDigest, expectedStateDigest, domainPlanHash: domainPlanHash ?? null }))`（64 位小写 hex）。承载**完整目标修订 + 现状基线 + 期望态**的双绑定指纹：两阶段工具以 `preview.previewHash` 承载双绑定校核；单阶段写工具则 **`preview.planHash === preview.previewHash`**。 |
   | `taskPlanHash` | 任务计划层（`AgentTaskPlan.planHash`，原 `agent-task.repository.ts`） | 表示当前 Agent 任务多步骤计划版本整体的结构哈希，仅用于 `AgentTaskService.acpBinding` 核对任务计划版本未漂移，**不得与单次操作审批哈希（`domainPlanHash` / `previewHash` / `actionHash`）混用**。 |

2. **64 位哈希脱敏豁免（M135-2）**：
   - `apps/desktop/src/main/services/agent-task.service.ts` 的 `recordEvent`（现网行 923–942 附近）在执行 `sanitizePayload(draft.payload)` 后，对 `draft.type === 'approval'` 中所有满足 `/^[a-f0-9]{64}$/i` 的 `actionHash`、`planHash`（及可选 `previewHash`）一律豁免 `maskSensitive` 中的手机号（11 位数字）与身份证号（18 位数字）误匹配，确保落盘审计与事件流中的 SHA-256 哈希完整无损。

3. **审批请求与事件统一引用（M135-1）**：
   - `AgentApprovalInput`（`main/ai/mcp/tools/context.ts`）：新增可选字段 `preview?: ChangePreviewSummary`、`planHash?: string`；
   - `AiApprovalRequest`（`shared/contracts/ai.ts`）：新增可选字段 `preview?: ChangePreviewSummary`；
   - `AgentTaskApprovalRequest`（`shared/contracts/agent-task.ts`）：新增可选字段 `preview?: ChangePreviewSummary`；
   - `detail?: string` 保留由 `formatPreviewApprovalDetail(preview)` 生成的脱敏纯文本回退，确保向后兼容；
   - `engine.ts` `requestAgentApproval` 强校验 `input.preview.status === 'ready'`、`input.preview.expiresAt > Date.now()`、`input.preview.planHash === resolvedPlanHash`，并将权威 `planHash` 同步写入 `AiApprovalRequest.planHash` 与 `agentTaskService.recordAcpApproval({ actionHash: planHash, ... })`。

4. **防 TOCTOU 四点一致性与 144 协作边界**：
   - **校验点 1（预演 → 写工具入口）**：单阶段写工具按 `(taskId, tool, connectionId, canonicalParamsHash)` 自动复用本轮有效预演（无需给既有写工具加 `previewId` 入参）；两阶段写工具通过 `peekPlan` 核对 `domainPlanHash` 未变化；
   - **校验点 2（写工具 → `engine.ts` 审批请求）**：强制 `preview.status === 'ready'` 且 `planHash` / `previewHash` 完整一致；
   - **校验点 3（与 144「本次对话允许」的协作红线）**：144 低/中风险会话授权仅免除交互点击，**严禁跳过 135 的前置幂等短路、确定性冲突拦截与锁内 TOCTOU 复核**（完整 7 步冻结管线见 `plan.md` §3.1）；
   - **校验点 4（审批通过 → 锁内 `verifyBeforeCommit`）**：进入 `withDeploymentLock`（或模块页锁）后，重新核验 `signal`、`scope`、`resolveEffectiveDeniedTools`、`preview.expiresAt`、服务端保留的完整 `fullTargetRevision` 以及远端关键基线 `observedDigest`（文件 `before` 哈希、服务/容器态、部署 `nextVersion`、K8s `uid` 等），漂移即抛出 `revision_mismatch` / `resource_drift` 立即阻断。

---

## 6. 现状幂等检查、确定性冲突与联动禁用规范

### 6.1 现状幂等检查（`noop` / `alreadySatisfied`，Q5 + Q6 + M135-5）

**零误判铁律**：仅当同时满足以下 4 项条件时，才允许判定 `status: 'noop'`（`idempotency.alreadySatisfied === true`）：
1. 已通过真实只读探查获取当前目标现状，且携带本轮新鲜 `evidenceRef`；
2. 判定置信度 `confidence === 'exact'`（估算值、探测超时、权限不足、状态未知一律不得判 `noop`）；
3. 已通过全部前置安全与归属校验且不存在任何 `severity === 'blocking'` 冲突；
4. 动作本身具备语义幂等性（`restart`、`reload`、通用一次性脚本、批量发布等**绝不判 `noop`**）。

| 工具 / 场景 | 精确 `noop` 条件（`confidence: 'exact'`） | 非幂等 / 保守 `ready` / 冲突优先场景 |
|---|---|---|
| `ops_sftp_write` / `ops_file_apply` / `ops_file_diff` | 远端文件现存 SHA-256 严格等于目标内容 SHA-256 | 新建文件、内容不同、路径非法/不可读 |
| `ops_file_restore` | 备份与归属合法且当前文件 SHA-256 已等于目标恢复 `before` 哈希 | 备份缺失或哈希不匹配报 `file_conflict` |
| `ops_service_action` | `action='start'` 且当前 `state==='active'`；或 `action='stop'` 且当前 `state==='inactive'` | `restart`、`reload` 或状态为 `failed`/`activating`/`unknown` |
| `ops_docker_action` | `action='start'` 且容器当前 `running`；或 `action='stop'` 且容器当前 `exited`/`created` | `restart` 或容器不存在（报 `precondition_failed`） |
| `ops_host_change_apply` / `ops_host_change_plan` | `install` 目标包已安装且满足版本；`flush_dns` 探测 `needed === false` | `reload_nginx` 始终为 `ready` |
| `ops_env_init_apply` / `ops_env_init_plan` | `packages.length === 0` 且 `daemon.json` `before === after` 且 `enabled === true` 且 `active === true` | 任一项需变更 |
| `ops_k8s_scale_deployment` | 实时查询 Deployment 当前 `spec.replicas === targetReplicas` 且 `uid` 匹配 | `uid` 不匹配报 `resource_drift` |
| `ops_k8s_update_image` | 实时查询目标容器当前 `image === targetImage` 且 `uid` 匹配 | 容器名不存在报 `precondition_failed` |
| `ops_create_inspection_plan` | 已存在完全同名、同模板、同目标集合、同 cron 且 `enabled === true` 的巡检计划 | 同名但配置不同报 `name_conflict` |
| `ops_llm_stop` / `ops_llm_uninstall` | 受管部署当前已处于 `stopped` 且端口释放 / 已处于 `uninstalled` 且容器已移除 | 容器状态漂移报 `resource_drift` |
| `ops_storage_cleanup`（建议项闭合） | **必须先完成全部路径归属校验（位于 `roots` 内）、非受保护路径与非软链校验**；全部路径通过安全校验且均已不存在时才判 `noop` | 任一路径越界、命中受保护路径、软链或活跃文件窗口，优先报 `file_conflict`（绝不误判 `noop`） |
| `ops_redis_write`（Q6 拍板） | **一期仅限 `DEL` 命令**：通过只读 `EXISTS` 确认目标键均不存在时判精确 `noop`（不回显敏感键值） | `SET` / `HSET` / `EXPIRE` / `INCR` 等全部保守走 `ready`（`confidence: 'not_applicable'`） |
| `ops_mysql_write` / `ops_postgres_write`（Q6 拍板） | **一期不做 SQL 改写与行级 `noop`**：仅通过既有只读 `inspectMysqlWrite`/`inspectPostgresWrite` 提供结构化语句预览、`EXPLAIN` 预估影响行数（`confidence: 'estimated'`）与语法/WHERE/DDL/只读连接冲突检测 | 始终 `ready` 或 `conflict`（绝不改写原 SQL） |
| `ops_ssh_run_script` | 默认 `confidence: 'not_applicable'`，不判 `noop` | 始终 `ready` 或 `conflict` |

**默认短路与 116 终态协同（Q5 + M135-5）**：
- 写工具在审批前命中精确 `noop` 时，默认直接短路返回 `ChangeNoopReceipt`（不弹审批、不执行写入，不增 `force` 参数）；若用户坚持生效，由 Agent 说明现状差异与风险并引导改用显式非幂等动作（如改 `start` 为 `restart`）；
- 扩展 `acp-outcome.ts` 的 `unchangedTarget(name, result)`：兼容既有回执并统一识别合法 `ChangeNoopReceipt`（强校验 `status === 'unchanged' && alreadySatisfied === true && ok === true && verified === true && typeof evidenceRef === 'string' && evidenceRef.length > 0 && !approvalId` 且工具属于允许幂等短路集合）；
- 扩展 `acp-cycle.ts` 的 `finishUnchanged(attempt, tool)`：当 `['ops_sftp_write', 'ops_file_apply', 'ops_file_restore'].includes(tool)` 时统一置 `this.fileVerified = true`，防止后续文件回读校验误报，同时保留 `alreadySatisfied` 纠偏文案防止模型谎称“已执行写入/启动”。

### 6.2 确定性冲突检测与全量联动禁用（8 类冲突码 + Q4 + M135-5 + M135-6）

| 冲突码（`code`） | 典型触发场景 | 默认级别 | 建议输出（`suggestion` 示例） |
|---|---|---|---|
| `name_conflict` | 巡检计划同名但参数不同；受管服务/容器/059 提供商名称已被非受管对象占用 | `blocking` | 修改名称、先查看已有同名对象，或确认是否更新原对象 |
| `port_conflict` | 目标 TCP 端口已被非本受管服务进程监听，或端口监听状态无法核对（`unknown`） | `blocking` | 更换空闲端口，或先通过只读工具核查占用进程 |
| `file_conflict` | 路径越界/受保护路径/非普通文件/软链穿越/全局可写；`ops_file_restore` 备份哈希不匹配；`ops_storage_cleanup` 命中活跃文件 | `blocking` | 核对目标路径、权限与文件哈希后重新预演 |
| `revision_mismatch` | 目标连接配置已修改（`scopeRevision` 或完整 `fullTargetRevision` 变化） | `blocking` | 刷新任务范围重新选择目标连接后再预演 |
| `lock_busy` | `getDeploymentLockStatus(connectionId).locked === true`、全局并发锁已达上限（4）或模块页锁占用 | `blocking` | 等待当前目标变更结束后重试预演 |
| `precondition_failed` | OS/架构/Docker/GPU/显存/磁盘不足、SQL 缺 `WHERE`/命中 DDL、配置 JSON/YAML 语法错误、脚本命中危险规则、缺 `moduleAdmin` 或生产工单、只读连接禁止写入 | `blocking` | 按具体缺失项补齐前置条件或改用专用工具 |
| `resource_drift` | K8s `uid` 变化、Compose/LLM `nextVersion` 变化、审批等待期间文件 `before` 哈希或容器/服务状态改变 | `blocking` | 目标状态已漂移，请重新调用 `ops_change_preview` 核对最新现状 |
| `policy_denied` | `resolveEffectiveDeniedTools(tool, params)` 命中 114 本地治理禁用策略（含全部联动禁用规则） | `blocking`（Q4：只读预演可见且强标 `conflict` + 不可执行；写路径直接阻断） | 该写工具（或其关联回滚/写工具）已被本地治理策略禁用，仅可查看预演、禁止提交执行；如需执行请由用户在 AI 治理设置中调整 |

- **114 全量联动禁用共享纯函数（M135-6）**：在 `apps/desktop/src/main/ai/governance.model.ts` 抽离 `resolveEffectiveDeniedTools(tool, params?, context?)`，集中维护并消除各文件重复判定：
  - `ops_file_apply` / `ops_file_restore` ↔ `ops_sftp_write`；
  - `ops_docker_deploy` ↔ `ops_deploy_execute`，且含 `rollbackVersion` / 自动恢复时追加 `ops_deploy_rollback`；
  - `ops_lb_apply` / `ops_lb_adjust` → 追加 `ops_lb_rollback`；
  - `ops_project_release_execute`（含 `autoRollback`）→ 追加 `ops_project_release_rollback`；
  - `ops_llm_apply`（含 `rollbackVersion`）→ 追加 `ops_llm_rollback`；
  - `ops_module_apply` → 除自身外按 `action` 追加对应映射写工具（`scheduled.save`/`scheduled.enable` → `ops_create_inspection_plan`，`infra.scale` → `ops_k8s_scale_deployment`，`infra.image` → `ops_k8s_update_image`，`infra.revert` → `ops_k8s_rollback_deployment`）。
- **审批前阻断结构化标记与精准收口豁免（M135-5 / R135-1）**：
  - `AgentTaskEventPayloads['tool_result']` 增加 `preApprovalBlocked?: 'conflict' | 'policy_denied' | 'hard_blocked'`；
  - 写工具在进入 `requestApproval` 前因确定性冲突、治理策略禁用或 144 硬红线失败时，`engine.ts` 记录 `ok: false` + 对应 `preApprovalBlocked`，`AcpCycle.finish` 遇到 `preApprovalBlocked` 时将真实冲突/禁用/红线原因写入 `this.blocked`（不以通用的「变更失败或回执不完整，请核对原记录，禁止重放」覆盖真实原因）；
  - `acp-outcome.ts` 的 `reviewAcpEvents()` 仅在 `!result.ok && result.preApprovalBlocked` 时豁免追加「缺少本次变更审批编号」（仍完整保留真实冲突/禁用/红线失败原因）；**铁律：`result.ok === true && result.write && !result.approvalId` 永不豁免**。

---

## 7. 界面与交互约束（M135-7 + Q3）

- **严守模块增量约束**：**不新增独立页面、不新增侧边栏入口、不新增独立弹窗、不新增设置项、不新增 IPC 通道**。
- **独立纯组件抽离（`ChangePreviewBlock.tsx`，M135-7）**：
  - 新建纯展示组件 `apps/desktop/src/renderer/src/components/ai/ChangePreviewBlock.tsx`（仅接收 `{ preview: ChangePreviewSummary; compact?: boolean }`，无 Store 依赖、无 IPC 调用）；
  - 展示内容：目标连接/环境/资源类型/资源标识与修订前 12 位摘要、意图摘要（`intentSummary`）、变更要点（`changes`）、可折叠差异/脚本预览（`diffs`，标注「远端数据仅作展示」与截断提示）、包版本变化表（有则展示）、受影响服务与业务中断高亮（`mayInterruptTraffic`）、非阻断冲突告警（`conflicts` / `warnings`）、验证方式（`verification`）与回滚方式（`rollback`，不支持自动回滚时显式警示）；
  - **135 接入**：在既有 `ApprovalDialog.tsx` 中当 `request.preview` 存在时直接嵌入 `<ChangePreviewBlock preview={request.preview} />`（缺省时 100% 回退既有 `request.detail` `<pre>` 展示，按钮与 60s 超时/二次确认零回归）；
  - **144 复用**：144 对话内权限卡片直接复用 `<ChangePreviewBlock preview={request.preview} compact />`，零重复实现。

---

## 8. 数据模型与生命周期（M135-4）

- **无新数据库表、无新落盘文件**：预演属于短生命周期只读快照，严禁落盘。
- **主进程内存预演缓存池（`ChangePreviewStore`）**：
  - 容量上限：`64` 条（FIFO 淘汰过期与最旧条目），TTL 默认 `5 分钟`（底层领域计划更短时取较小值，如 2 分钟），定时器 `.unref()`；
  - 作用域绑定：`taskId`、`signal`（`AbortSignal`）、`connectionIds`、服务端完整 `fullTargetRevision`（对外仅透出前 12 位摘要）、`tool`、`canonicalParamsHash`、`planHash`、`previewHash`；
  - 失效条件：任务结束/取消（`signal.aborted`）、连接修订变化、TTL 到期或被对应写执行单次消费后立即失效。
- **私有计划池只读窥视与防耗尽（M135-4）**：
  - 所有两阶段私有计划池（`deployment-plan.service.ts`、`llm-deploy.service.ts`、`maintenance.tools.ts`、`modules/gateway.ts`、`kube.service.ts`、`load-balancer.service.ts`、`project-release.service.ts`）新增内部只读方法 `peekPlan(planId, planHash)`：**绝不删除/消费条目、绝不延长 `expiresAt`**；
  - 单阶段写工具的底层 `prepare*` 探查（`script.service.ts`、`storage-governance.service.ts`、`service.service.ts`、`docker.service.ts`、`release.service.ts`、`fault.service.ts`）在独立 `ops_change_preview` 调用路径中采用**无状态只读探查**或在提取结构化结果后**立即释放/清理临时 `previewId`**，保证连续调用 `ops_change_preview` **40 次**既不耗尽任何写预览池（容量 32），也不消费既有合法 `planId`。

---

## 9. 权限、安全、脱敏与契约保护

1. **只读预演物理隔离与意图锁定（M135-3）**：
   - `ops_change_preview` 为只读工具，严禁触发写操作、消费 `planId`、获取 `deployment-lock` 或弹出写审批；
   - `cross-module.ts` 将「预演 / 变更预演 / dry-run」（在不伴随「并执行 / 然后执行 / 再执行 / 并应用 / 并部署」时）纳入 `readOnlyLocked`，防止纯预演请求意外进入 `change` 模式。
2. **凭据零泄露、防注入与哈希免误伤（M135-2）**：
   - `ChangePreview` 与 `ChangePreviewSummary` 全字段经 `maskSensitive()`，含远端内容的字段再经 `sshEvidence()` 脱敏、过滤控制字符并隔离提示注入（`[疑似指令，已隔离]`），强制 `untrusted: true`；
   - `ChangeTargetRef.targetRevision` 对外仅暴露前 12 位摘要，服务端保留完整指纹用于严格比对；
   - `agent-task.service.ts` 对 `/^[a-f0-9]{64}$/i` 的 `actionHash`/`planHash` 豁免手机号/身份证正则误打码。
3. **输出字节硬上限**：
   - 单条 `diff.contentPreview` / `diff.unifiedDiff`：完整预演 ≤ `8 KiB`，审批摘要 ≤ `4 KiB`；
   - `ChangePreview` 总序列化 ≤ `32 KiB`，`ChangePreviewSummary` 总序列化 ≤ `16 KiB`；超限仅裁剪大块 diff/尾部列表并置 `truncated: true`，严禁裁剪 `planHash`、`previewHash`、`status`、`idempotency`、`conflicts`、`rollback`、`target`。
4. **审计脱敏**：`ops_change_preview` 审计清空原始入参，仅记录主 `connectionId` 与预演元数据（`evidenceRef: 'preview:<uuid>'`）；写工具命中 `noop` 审计记 `status: 'ok'`、不误标 `approval: 'denied'`。
5. **契约快照零破坏（Q1）**：按合入顺序 `118 → 135 → 144`，后合入分支只在 `EXPECTED_TOOL_ORDER` 末尾追加，**严禁改动 `0..124` 既有工具顺序、名称、读写标记、说明、schema 与快照哈希**；`WRITE_TOOLS` 保持 40 项不变。

---

## 10. 验收标准（含负向场景）

### 10.1 本地自动化与契约门禁（阶段二必达）

1. **契约与治理一致性**：
   - 独立 135 分支：`registry.test.ts` 通过（`125 → 126`，`changePreview: 1`），`tool-contract.test.ts` 通过（前 125 项 `0..124` 哈希零变化），`deployment-governance.test.ts` 通过（写工具保持 `40`）；合入 118 后总工具为 `128`，前 125 项仍零变化。
2. **只读隔离、多连接范围与防池耗尽（M135-3 / M135-4）**：
   - `cross-module.ts` 单测：纯「预演 / dry-run」落入 `readOnlyLocked`；「先预演并执行」正常允许 `change`；
   - `ops_change_preview` 单测：多连接工具（如 `ops_create_inspection_plan`、`ops_lb_plan`、`ops_release_batch`）任一连接越界或修订失效均直接拒绝；审计记录含主 `connectionId` 与 `preview:<uuid>` 且不含原始敏感入参；
   - **防耗尽专项单测（M135-4）**：连续调用 `ops_change_preview` **40 次**（覆盖单阶段与两阶段工具），断言写预览池/计划池不溢出（不抛「待审批计划过多」），且预先生成的合法 `planId` 在 40 次只读预演后仍可正常消费且 TTL 未被延长。
3. **三哈希、脱敏免误伤与防 TOCTOU（M135-1 / M135-2）**：
   - 验证两阶段工具 `preview.planHash === domainPlanHash` 且携带独立 `previewHash`；单阶段工具 `preview.planHash === preview.previewHash`；均与 `taskPlanHash` 清晰隔离；
   - `agent-task.service.ts` 单测：构造含 11 位手机号片段（如 `13812345678`）或 18 位数字片段的 64 位 hex `actionHash` / `planHash`，验证落盘事件中哈希逐字完整不被打码，而普通 `detail` 文本中的真实手机号/密钥仍被正常脱敏；
   - 锁内 `verifyBeforeCommit` 负向单测：审批后模拟连接修订变更、文件 `before` 哈希漂移、K8s `uid` 变化、Compose/LLM `nextVersion` 变化、114 策略加严，100% 阻断写入。
4. **精确幂等、保守数据库边界与 `finishUnchanged`（Q5 / Q6 / M135-5 / 建议项）**：
   - 正向：文件同哈希（`ops_sftp_write`/`ops_file_apply`/`ops_file_restore`）、服务/容器态已满足、K8s 同副本/同镜像、Docker 初始化/主机单包/DNS 已满足、巡检计划同名同配置已启用、LLM 已停/已卸、`ops_redis_write` `DEL` 不存在键、以及**已通过归属/非受保护/非软链校验且均已不存在的 `ops_storage_cleanup`** 均返回精确 `noop` 且零审批、零写入；
   - 负向：`ops_storage_cleanup` 命中越界/受保护路径/软链优先报 `file_conflict` 不判 `noop`；`ops_mysql_write`/`ops_postgres_write` 与非 `DEL` Redis 命令保守不判 `noop`；`restart`/`reload`/脚本/探查失败/无 `evidenceRef` 不判 `noop`；`ops_file_apply` 与 `ops_file_restore` 走 `finishUnchanged` 后 `fileVerified === true` 不触发误纠偏。
5. **114 联动禁用与审批前阻断豁免（Q4 / M135-5 / M135-6）**：
   - `resolveEffectiveDeniedTools` 单测覆盖全部联动规则（`ops_file_apply/restore ↔ ops_sftp_write`、`ops_docker_deploy ↔ ops_deploy_execute → rollback`、`ops_lb_apply/adjust → rollback`、`ops_project_release_execute → rollback`、`ops_llm_apply → rollback`、`ops_module_apply` 能力映射）；禁用任一联动工具时，`ops_change_preview` 返回 `status: 'conflict'` + `policy_denied (blocking)` 且明示不可执行；
   - `reviewAcpEvents` 单测：验证 `!result.ok && preApprovalBlocked`（`'conflict' | 'policy_denied' | 'hard_blocked'`）不追加「缺少本次变更审批编号」而保留真实错误；同时负向断言 `result.ok === true && result.write && !result.approvalId`（即使伪造 `preApprovalBlocked`）**永不豁免**，必须报「缺少本次变更审批编号」。
6. **独立纯组件与工程门禁（M135-7）**：
   - `ChangePreviewBlock.tsx` 与 `ApprovalDialog.tsx` 测试：验证有 `preview`（含 12 位修订摘要、diff、包变化、中断告警、回滚提示）与无 `preview`（纯 `detail` 回退）渲染均正确；
   - `npm run typecheck`、非集成全量单测、隔离构建（`opswharf-135/build`）全部通过。

### 10.2 真机与 144 联调项（留待阶段三）

- **[待联调-1]** 真实 Linux SSH 主机端到端走查：只读「预演」→ `noop` 免审批验证 → 真实变更审批弹窗 `ChangePreviewBlock` 核验 → 远端修改制造漂移验证 TOCTOU 阻断。
- **[待联调-2]** 与 `144-agent-risk-approval-card` 合流联调：验证 `118 → 135 → 144` 合并后总工具 128、前 125 项快照零变更、144 直接复用 `ChangePreviewSummary` + `ChangePreviewBlock.tsx`、以及 7 步冻结管线下「本次对话允许」不绕过 135 幂等/冲突/TOCTOU 门禁。

---

## 11. 已拍板决策与复审收敛记录（无残留待决项）

| 编号 | 议题 / 联审条目 | 已拍板收敛方案 |
|---|---|---|
| **Q1** | 预演入口形态与契约快照 | **方案 A**：末尾追加只读 `ops_change_preview`（写工具内部自动接入预演与幂等/冲突拦截）；按合入顺序 `118 → 135 → 144` 最终总工具 **128**、写工具 **40**、前 **125 项（`0..124`）** 契约快照哈希零变化。 |
| **Q2 / M135-2** | 三类哈希分工与脱敏豁免 | 两阶段工具 `preview.planHash === domainPlanHash`，另以 `preview.previewHash` 承载含基线摘要的完整双绑定哈希；任务级哈希统一称 `taskPlanHash`；单阶段工具自动复用本轮预演；`agent-task.service.ts` 对 `/^[a-f0-9]{64}$/i` 的 `actionHash`/`planHash` 豁免手机号/身份证正则脱敏。 |
| **Q3 / M135-1 / M135-7** | 135/144 共享契约与 UI 组件 | 冻结 `shared/contracts/change-preview.ts` 的 `ChangePreviewSummary`（含 `source?: 'dry_run_135' \| 'tool_preview'`、统一冲突级别 `'blocking' \| 'warning'`、`previewHash?`）供 `AiApprovalRequest` / `AgentTaskApprovalRequest` / `AgentApprovalInput` 统一引用；抽离独立纯组件 `ChangePreviewBlock.tsx` 供 135 旧弹窗嵌入与 144 卡片直接复用。 |
| **Q4 / M135-6** | 114 禁用写工具预演与联动禁用 | 允许只读预演，但强制返回 `status: 'conflict'` + `policy_denied (blocking)` 并明示不可执行；抽离共享纯函数 `resolveEffectiveDeniedTools(tool, params)` 覆盖全部 114 联动禁用规则。 |
| **Q5** | `noop` 与强制执行边界 | 不增 `force` 参数，精确 `noop` 默认短路不写不审批；用户坚持生效时由 Agent 说明差异风险并引导显式非幂等动作。 |
| **Q6** | 数据库/Redis 一期 `noop` 深度 | 一期保守：不做 MySQL/PostgreSQL SQL 改写与行级 `noop`；Redis 仅限 `DEL` 目标键不存在做精确 `noop`。 |
| **M135-3** | 多连接范围、审计与只读锁意图 | `ops_change_preview` 按目标工具白名单提取全部关联连接强校验 `assertInScope + scopeRevision`，写主 `connectionId` 与元数据入审计（`evidenceRef: 'preview:<uuid>'`）；`cross-module.ts` 将纯「预演 / dry-run」纳入 `readOnlyLocked`。 |
| **M135-4** | 私有计划池只读窥视与防耗尽 | 私有计划池增加只读 `peekPlan`（不消费、不续期）；单阶段适配器采用无状态探查或即时释放，单测断言连调 40 次不耗尽写预览池且不消费既有 `planId`。 |
| **M135-5 / R135-1** | 审批前阻断豁免、`AcpCycle.finish` 保留真实原因与 `finishUnchanged` | `tool_result` 增加 `preApprovalBlocked?: 'conflict' \| 'policy_denied' \| 'hard_blocked'`，仅 `!result.ok && preApprovalBlocked` 时豁免缺审批号报错（`result.ok === true && write && !approvalId` 永不豁免）；`AcpCycle.finish` 遇 `preApprovalBlocked` 保留真实冲突/禁用/红线原因不被通用报错覆盖；`finishUnchanged` 扩展覆盖 `ops_file_apply` / `ops_file_restore`；`ChangePreviewSummary.conflicts?` 统一采用 `ChangeConflict[]`；7 步管线顺序与 144 对齐（Step 2 为 144 前置硬拒绝留空槽位 → Step 3 为 135 预演/精确 `noop`/冲突阻断）。 |
| **建议项 1 & 2** | 清理校验顺序与修订截断展示 | `ops_storage_cleanup` 先校验路径归属/非受保护/非软链再判 `noop`；`ChangeTargetRef.targetRevision` 对外展示前 12 位摘要，服务端保留完整指纹比对。 |
