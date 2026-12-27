# 135 实施计划（135-agent-change-preview-idempotency）

> 基线：`develop@2ee0572`（分支 `Yang-root/135-agent-change-preview-idempotency`）  
> 状态：阶段一规格定稿版（已闭合 M135-1～M135-7、收口项 R135-1、Q1–Q6 拍板口径、2 项建议项、135+144 统一 7 步冻结管线与 `118 → 135 → 144` 合入顺序，无残留待决项）  
> 分层约束：严格单向 `View → Controller → Service → Model → Connector`，不新增独立模块/页面/设置项、不新增 IPC 通道。

---

## 1. 现有实现核对（复用 / 缺口）

逐文件核对现网基线 `2ee0572` 的关键代码，明确可复用底座与真实缺口：

| 现有文件 | 已有能力（复用） | 真实缺口（135 补齐） |
|---|---|---|
| `apps/desktop/src/shared/contracts/write-tools.ts` | 集中维护全部 **40 个**写工具清单 `WRITE_TOOLS`，与 114 治理 UI 与 `registry.test.ts` 强一致 | 无；135 新增 `ops_change_preview` 为只读工具，保持 40 个写工具不变 |
| `apps/desktop/src/main/ai/governance.model.ts` | `DENIABLE_WRITE_TOOLS`、`isWriteToolDenied(policy, tool)` | 缺少共享纯函数 `resolveEffectiveDeniedTools(tool, params)` 统一 114 联动禁用（M135-6） |
| `apps/desktop/src/main/ai/mcp/registry.ts` | `EXPECTED_TOOL_ORDER`（125 项）、`DOMAIN_FACTORIES`（17 域）、`AgentToolGate` 并发/写互斥与限流 | 按 `118 → 135 → 144` 末尾追加 `changePreview` 工厂与 `ops_change_preview`，零改动前 125 项（`0..124`） |
| `apps/desktop/src/main/ai/mcp/tool-contract.test.ts` | 对全部工具计算 `sha256([description, inputSchema])` 快照 | 保护前 125 项（`0..124`）哈希零变化，仅末尾追加 |
| `apps/desktop/src/main/ai/mcp/tools/context.ts` | `AgentApprovalInput`、`guarded` / `guardedWrite`、`receiptWrites`、策略与 scope 复核、审计脱敏 | 1）`AgentApprovalInput` 引用冻结 `preview?: ChangePreviewSummary` 与 `planHash?: string`（M135-1）；<br>2）`guarded` 对 `ops_change_preview` 清空原始入参，写入主 `connectionId` 与预演元数据（`evidenceRef: 'preview:<uuid>'`）（M135-3）；<br>3）`guardedWrite` 识别统一 `ChangeNoopReceipt` 免标失败/拒绝 |
| `apps/desktop/src/main/ai/engine.ts` | `requestAgentApproval` / `askApproval` / `respondApproval`、`planHash` 绑定、60s 超时、生产二次确认、`AsyncLocalStorage` 上下文 | 1）校验并透传 `preview?: ChangePreviewSummary` 至 `AiApprovalRequest`；<br>2）统一落地三哈希分工（`domainPlanHash` / `previewHash` / `taskPlanHash`）；<br>3）审批前被确定性冲突/治理禁用/红线阻断时记录 `preApprovalBlocked`（M135-5） |
| `apps/desktop/src/main/services/agent-task.service.ts` | `acpBinding`、`recordAcpApproval`（行 923–942 附近 `recordEvent` 仅豁免等于 `taskPlanHash` 的 `planHash`）、`sanitizePayload` | 对 `draft.type === 'approval'` 中满足 `/^[a-f0-9]{64}$/i` 的 `actionHash`/`planHash`（及可选 `previewHash`）统一豁免手机号/身份证正则脱敏（M135-2）；同步支持 `AgentTaskApprovalRequest.preview?` |
| `apps/desktop/src/main/ai/agent-task/acp-outcome.ts` | `unchangedTarget(name, result)`、`acpToolFailure()`、`reviewAcpEvents()` | 1）`unchangedTarget` 泛化识别统一 `ChangeNoopReceipt`；<br>2）`reviewAcpEvents` 仅当 `!result.ok && result.preApprovalBlocked` 时豁免「缺少本次变更审批编号」（`result.ok === true && result.write && !result.approvalId` 永不豁免）（M135-5） |
| `apps/desktop/src/main/ai/agent-task/acp-cycle.ts` | `repeatable` 集合、`finishUnchanged()`、`alreadySatisfied` 纠偏文案 | `repeatable` 追加 `'ops_change_preview'`；`finishUnchanged` 扩展 `fileVerified = true` 覆盖 `ops_sftp_write`、`ops_file_apply`、`ops_file_restore`（M135-5） |
| `apps/desktop/src/main/ai/cross-module.ts` | 意图分类（`readOnlyLocked`、`planOnly`、`mode`）与提示词约定 | 将纯「预演 / 变更预演 / dry-run」（不伴随「并执行 / 然后执行 / 并应用 / 并部署」）纳入 `readOnlyLocked`（M135-3），并补充先预演、尊重 `noop` 与冲突提示词 |
| `apps/desktop/src/main/services/deployment-lock.ts` | `claimDeployment` / `withDeploymentLock`（单机互斥、全局上限 4、120/min 限流） | 增加纯只读导出 `getDeploymentLockStatus(connectionId)`（不抢锁、不消耗限流窗口） |
| 既有私有计划池与单阶段 `prepare*` 服务（`deployment-plan.service.ts`、`llm-deploy.service.ts`、`maintenance.tools.ts`、`modules/gateway.ts`、`kube.service.ts`、`load-balancer.service.ts`、`project-release.service.ts`、`script.service.ts`、`storage-governance.service.ts`、`service.service.ts`、`docker.service.ts` 等） | 各自维护短期内存 `plans` / `previews` Map（容量通常 32） | 两阶段计划池补充内部只读 `peekPlan(planId, planHash)`（不消费、不续期）；单阶段探查支持无状态只读或即时清理临时 `previewId`，确保连调 40 次不耗尽写预览池（M135-4） |
| `apps/desktop/src/renderer/src/components/ai/ApprovalDialog.tsx` | 116 统一审批弹窗（环境/风险徽标、纯文本 `detail`、`planHash`、生产二次确认、退回修改） | 抽离独立纯组件 `ChangePreviewBlock.tsx` 嵌入 `ApprovalDialog.tsx`（无 `preview` 时完全回退原 `detail`），供 144 权限卡片直接复用（M135-7） |

---

## 2. 总体架构与分层映射

严格保持单向依赖：**View → Controller → Service → Model → Connector**（无反向依赖、无新增 IPC 通道）：

```text
[View / 现有组件最小增量 + 独立纯展示子组件]
  ChangePreviewBlock.tsx (新建纯组件，零 Store/IPC 依赖：135 嵌入 ApprovalDialog.tsx，144 权限卡片直接复用)
  ApprovalDialog.tsx (嵌入 ChangePreviewBlock；无 preview 时 100% 回退 detail)
        │  复用既有 preload IPC（ai:event / agentTask:event，零新增通道）
        ▼
[Controller / 现有]
  ai.controller.ts / agent-task.controller.ts（无接口签名变化）
        │
        ▼
[AI 运行时 & MCP 工具层]
  ai/governance.model.ts (抽离共享纯函数 resolveEffectiveDeniedTools，全量 114 联动禁用)
  ai/mcp/registry.ts (末尾追加 ops_change_preview；合并顺序 118 → 135 → 144，最终 128 工具 / 40 写工具，0..124 零变更)
  ai/mcp/tools/change-preview.tools.ts (新建：ops_change_preview 只读入口、全连接白名单提取与作用域校验)
  ai/mcp/tools/context.ts (AgentApprovalInput.preview/planHash + 预演元数据审计含主 connectionId + noop 识别)
  ai/engine.ts (7 步管线对接、三哈希校验透传、preApprovalBlocked 标记)
  ai/agent-task/acp-outcome.ts (泛化 unchangedTarget；仅 !ok && preApprovalBlocked 豁免缺审批号)
  ai/agent-task/acp-cycle.ts (repeatable 追加 ops_change_preview；finishUnchanged 覆盖 sftp_write/file_apply/file_restore)
  ai/cross-module.ts (纯预演/dry-run 纳入 readOnlyLocked + 预演与幂等提示词)
        │
        ▼
[Service 层]
  services/change-preview.model.ts (新建：纯函数 canonicalJson / computeChangePlanHash / 12位修订摘要 / 冲突构造 / 脱敏裁剪 / 审批回退文本)
  services/change-preview.service.ts (新建：适配器注册表、内存票据池、previewChange、resolveOrPreviewForWrite、verifyBeforeCommit)
  services/deployment-lock.ts (最小扩展：只读 getDeploymentLockStatus)
  services/agent-task.service.ts (recordEvent 对 64 位 hex actionHash/planHash 豁免手机号/身份证脱敏)
  复用各领域只读探查与私有计划池只读 peekPlan（不消费、不续期、不耗尽池）
        │
        ▼
[Model 层 / 现有只读查询]
  connection.repository.ts / scheduled-task.repository.ts / deploy.repository.ts / llm-deploy.repository.ts
  （无新 SQLite 表、无新落盘文件）
        │
        ▼
[Connector 层 / 现有只读复用]
  ssh.connector.ts / docker.connector.ts / ssh-maintenance.py / llm-deploy.connector.ts / mysql / postgres / redis
```

---

## 3. 核心技术方案、统一 7 步冻结管线与合入顺序

### 3.1 135 + 144 统一 7 步冻结执行管线

为彻底消除 135（变更预演/幂等/冲突/TOCTOU）与 144（风险评估/对话内权限卡片/会话级授权）合流后的边界歧义，所有受控写工具统一遵循以下 **7 步冻结管线**（严格顺序，任一步阻断即停止后续步骤）：

```text
Step 1 [作用域、信号与 114 治理前置门禁]
  ├─ assertInScope(全连接) + scopeRevision + signal && !signal.aborted + taskWriteBlock
  └─ resolveEffectiveDeniedTools(tool, params) 检查 114 写工具及联动禁用
       → 命中禁用：审批前拦截，记 preApprovalBlocked: 'policy_denied'，不弹审批

Step 2 [144 前置硬拒绝（135 阶段留空槽位）]
  └─ 144 阶段在此接入静态硬红线拦截（灾难性/不可逆/凭据外传/提示注入）：
       → 命中硬红线：审批前直接阻断，记 preApprovalBlocked: 'hard_blocked'，不进入预演与审批
       （135 阶段保留统一扩展槽位为无操作直通，仅维持既有 assertAgentScript 等受控前置校验）

Step 3 [135 预演、精确 noop 与确定性冲突阻断]
  ├─ resolveOrPreviewForWrite：复用同轮有效预演或实时只读探查（不耗尽池、不消费 planId）
  ├─ 若存在 severity === 'blocking' 冲突（含 revision_mismatch/lock_busy/port/file/name/precondition/drift）：
  │    → 审批前拦截，记 preApprovalBlocked: 'conflict'，返回结构化冲突与修复建议，不弹审批
  ├─ 若命中精确 noop（confidence === 'exact' && 新鲜 evidenceRef && 无冲突；清理类先校归属/非受保护）：
  │    → 默认短路返回 ChangeNoopReceipt（status='unchanged', alreadySatisfied=true），不弹审批、不写入
  └─ status === 'ready'：产出冻结 ChangePreviewSummary（conflicts?: ChangeConflict[]）与权威 planHash/previewHash

Step 4 [144 / 116 风险分级与人工授权（渲染共用 ChangePreviewBlock.tsx）]
  ├─ 135 阶段：沿用 116 确定性风险分级，弹出 ApprovalDialog（内嵌 ChangePreviewBlock），逐次确认 + 60s 超时 + 生产/高危二次确认
  ├─ 144 阶段：叠加 AI 风险评估并与确定性规则取更高风险；若命中合法低/中风险「本次对话允许」（绑 session/task/connection/revision/toolCategory）免点击，否则弹出对话内权限卡片（内嵌 ChangePreviewBlock），支持允许一次/本次对话允许/拒绝/退回修改
  └─ 审批请求与事件绑定 planHash / actionHash（64 位 hex 豁免手机号/身份证脱敏）

Step 5 [审批返回后复核与持锁]
  ├─ 复核 signal、scope、taskWriteBlock、resolveEffectiveDeniedTools、preview.expiresAt、taskPlanHash/stepId
  └─ 获取 withDeploymentLock(connectionId)（或模块页锁）

Step 6 [135 锁内防漂移二次核验（verifyBeforeCommit，防 TOCTOU）]
  ├─ 重新解析目标连接，逐字核对服务端保留的完整 fullTargetRevision 未变化
  ├─ 两阶段工具核对 domainPlanHash 与 previewHash 双绑定未变化
  └─ 适配器复核远端关键基线 observedDigest（文件 before 哈希、服务/容器态、nextVersion、K8s uid 等）
       → 漂移则立即抛出 revision_mismatch / resource_drift 中止写入，严禁沿用旧审批

Step 7 [受控执行、真实验证、审计与终态收敛]
  ├─ 执行写入 + 真实回读/健康复验
  ├─ 写入脱敏审计与任务事件（acp-outcome / acp-cycle 收敛）
  └─ 超时/断连/取消/回执不明统一转 manual_takeover，严禁自动重放
```

### 3.2 并行分支合入顺序与 MCP 工具快照保护（`118 → 135 → 144`）

为保证 `EXPECTED_TOOL_ORDER` 顺序唯一、避免合并冲突并绝对保护既有契约快照，固定合入顺序为 **`118 → 135 → 144`**：

| 阶段 | 分支 | 工具注册变更（`EXPECTED_TOOL_ORDER`） | 工具总数 / 写工具数 | 前 125 项（`0..124`）哈希 |
|---|---|---|---:|---|
| 基线 | `develop@2ee0572` | 104～117 既有 125 工具 | 125 / 40 | 基准快照 |
| 1 | `118-server-health-monitoring` | 末尾追加 118 的 2 个只读状态监测工具（索引 `125..126`） | 127 / 40 | **零变化** |
| 2 | `135-agent-change-preview-idempotency` | 独立开发分支相对 `2ee0572` 末尾追加 `ops_change_preview`（`125 → 126`）；合入 118 后位于索引 `127` | **128** / **40** | **零变化** |
| 3 | `144-agent-risk-approval-card` | 不新增 MCP 工具，复用 135 的 `ChangePreviewSummary` 与 `ChangePreviewBlock.tsx` | **128** / **40** | **零变化** |

> 约束：任何后合入分支只能在 `EXPECTED_TOOL_ORDER` 末尾追加自身新增只读工具，**严禁移动、修改或重排 `0..124` 既有工具及其 `description`/`inputSchema`**。

### 3.3 关键机制实现细则

1. **三哈希与双绑定校验（Q2 + M135-2）**：
   - `computeChangePlanHash` 生成 64 位小写 SHA-256 `previewHash`（输入覆盖 `schemaVersion`、`tool`、`connectionId`、完整 `fullTargetRevision`、规范化 `normalizedParams`、`observedBaselineDigest`、`expectedStateDigest`、`domainPlanHash`）；
   - 两阶段工具：`preview.planHash = domainPlanHash`，同时保留 `preview.previewHash` 做基线双绑定校验；
   - 单阶段工具：`preview.planHash = preview.previewHash`；
   - `agent-task.service.ts` `recordEvent` 对 `draft.type === 'approval'` 中满足 `/^[a-f0-9]{64}$/i` 的 `actionHash`/`planHash`（及可选 `previewHash`）在 `sanitizePayload` 后原样恢复，彻底避免手机号/身份证正则误打码。
2. **多连接白名单提取与只读锁意图（M135-3）**：
   - `extractPreviewConnectionIds(tool, params)` 为每个支持预演的工具显式定义连接提取器（如 `connectionId`、`connectionIds`、`backends[].connectionId`、按 `applicationId`/`releaseId`/`sourceReleaseId`/`eventId` 查只读记录反查 `connectionId`、按模块 `params` 提取目标连接），统一强制 `assertInScope` + `scopeRevision`；
   - 审计写入主 `connectionId`（首个授权连接）及元数据 `{ targetTool, previewId, planHash, previewHash, status, alreadySatisfied, conflictCount, evidenceRef: 'preview:<uuid>' }`；
   - `cross-module.ts` 的 `planOnly` / `readOnlyLocked` 规则追加 `/(?:预演|变更预演|dry[\s-]?run)/i`（排除后接「并执行/然后执行/再执行/并应用/并部署/并安装」等复合变更指令）。
3. **私有计划池 `peekPlan` 与无状态探查防耗尽（M135-4）**：
   - 两阶段池暴露内部纯只读 `peekPlan(planId, planHash)`：只读取并返回深拷贝快照，**不 `delete`、不刷新 `expiresAt`、不写入新条目**；
   - 单阶段探查（如 `prepareScriptRun`、`prepareStorageCleanup`、`prepareServiceAction`、`prepareDockerAction` 等）支持 `{ ephemeral?: true }` 或调用后立即 `releasePreview(previewId)`，确保独立 `ops_change_preview` 连续调用 **40 次**后写预览池占用增量为 `0` 且既有合法 `planId` 保持完整有效。
4. **共享纯函数 `resolveEffectiveDeniedTools`（M135-6）**：
   - 置于 `apps/desktop/src/main/ai/governance.model.ts`，集中收口全部 114 联动禁用规则（文件双向联动、Compose 双向及回滚联动、LB 回滚联动、项目发布回滚联动、LLM 回滚联动、模块能力映射写工具），`change-preview.service.ts`、`ssh-guard.ts`、`deployment.tools.ts`、`lb.tools.ts`、`project.tools.ts`、`llm-deploy.tools.ts`、`modules/gateway.ts` 统一调用，避免规则漂移。
5. **建议项精准落点**：
   - `ops_storage_cleanup` 适配器先复用 `prepareStorageCleanup` 的路径归属/非受保护路径/非软链/活跃窗口校验，存在任一安全拒绝项即报 `file_conflict`；仅当全部候选路径合法且均已不存在时才允许返回 `noop`；
   - `ChangeTargetRef.targetRevision` 由 `formatRevisionShort(fullTargetRevision)` 输出 `sha256(fullTargetRevision).slice(0, 12)`，服务端 `StoredChangePreview.fullTargetRevision` 保留完整指纹供哈希与 `verifyBeforeCommit` 比对。
6. **数据库保守边界（Q6）**：
   - `ops_mysql_write` / `ops_postgres_write` 仅复用只读 `inspectMysqlWrite`/`inspectPostgresWrite` 生成语句预览与 `EXPLAIN` 预估影响行数（`confidence: 'estimated'`），绝不改写原 SQL、不做行级 `noop`；
   - `ops_redis_write` 仅在 `command` 为 `DEL` 时用只读 `EXISTS` 检查目标键是否均不存在，均不存在判精确 `noop`（不回显键值），其余写命令一律保守走 `ready`。

---

## 4. 文件影响清单

### 4.1 新增文件（阶段二实施）

| 文件路径 | 层级 | 职责 |
|---|---|---|
| `apps/desktop/src/shared/contracts/change-preview.ts` | Shared | 冻结共享契约 `ChangePreview`、`ChangePreviewSummary`（含 `source`、`previewHash`、统一冲突级别）、`ChangeNoopReceipt`、`ChangeConflict` 等 |
| `apps/desktop/src/main/services/change-preview.model.ts` | Service (Pure) | `canonicalJson`、`computeChangePlanHash`、`formatRevisionShort`（12 位摘要）、8 类冲突构建器、`maskSensitive`+`sshEvidence` 脱敏与 32 KiB / 16 KiB 硬截断、`toChangePreviewSummary`、`formatPreviewApprovalDetail` |
| `apps/desktop/src/main/services/change-preview.service.ts` | Service | 适配器注册表（Tier 1 22 工具 + Tier 2 18 工具）、全连接提取校验、内存短期票据池、通用冲突与全量联动 `policy_denied` 管线、`previewChange`、`resolveOrPreviewForWrite`、`verifyBeforeCommit` |
| `apps/desktop/src/main/ai/mcp/tools/change-preview.tools.ts` | MCP Tool | 注册只读工具 `ops_change_preview` |
| `apps/desktop/src/renderer/src/components/ai/ChangePreviewBlock.tsx` | View (Pure) | 独立纯展示组件：渲染 `ChangePreviewSummary`（135 嵌入 `ApprovalDialog.tsx`，144 对话内权限卡片直接复用） |
| `apps/desktop/src/main/services/change-preview.model.test.ts` | Test | 哈希确定性、12 位修订摘要、canary 凭据/注入脱敏、32 KiB/16 KiB 截断不丢关键字段单测 |
| `apps/desktop/src/main/services/change-preview.service.test.ts` | Test | 22 核心适配器预演/精确 `noop`（含 Q6 保守数据库与清理先校验归属）/8 类冲突/连调 40 次不耗尽写预览池且不消费 `planId`（M135-4）/锁内 TOCTOU 阻断单测 |
| `apps/desktop/src/main/ai/mcp/change-preview-tool.test.ts` | Test | `ops_change_preview` 契约、多连接越界拦截、主 `connectionId`+`preview:<uuid>` 审计、`readOnlyLocked` 意图、`resolveEffectiveDeniedTools` 全量联动禁用、`preApprovalBlocked` 精准豁免与 `ok=true` 永不豁免、`finishUnchanged` 覆盖文件类单测 |

### 4.2 既有文件精确联动清单（阶段二实施）

| 文件路径 | 精确联动改动点 |
|---|---|
| `apps/desktop/src/shared/contracts/ai.ts` | `AiApprovalRequest` 引用可选字段 `preview?: ChangePreviewSummary`（M135-1） |
| `apps/desktop/src/shared/contracts/agent-task.ts` | `AgentTaskApprovalRequest` 引用可选字段 `preview?: ChangePreviewSummary`（M135-1）；`AgentTaskEventPayloads['tool_result']` 追加 `preApprovalBlocked?: 'conflict' \| 'policy_denied' \| 'hard_blocked'`（M135-5） |
| `apps/desktop/src/shared/api.ts` | 聚合导出 `./contracts/change-preview` |
| `apps/desktop/src/main/ai/governance.model.ts` | 新增共享纯函数 `resolveEffectiveDeniedTools(tool, params?, context?)` 覆盖 114 全部联动禁用（M135-6） |
| `apps/desktop/src/main/services/deployment-lock.ts` | 新增纯只读导出 `getDeploymentLockStatus(connectionId)` |
| `apps/desktop/src/main/services/agent-task.service.ts` | `recordEvent`（行 923–942 附近）对 `draft.type === 'approval'` 中满足 `/^[a-f0-9]{64}$/i` 的 `actionHash` / `planHash`（及可选 `previewHash`）豁免手机号/身份证正则脱敏（M135-2） |
| `apps/desktop/src/main/services/{deployment-plan,llm-deploy,kube,load-balancer,project-release,script,storage-governance,service,docker,release,fault}.service.ts` & `mcp/modules/gateway.ts` | 两阶段私有计划池新增内部只读 `peekPlan`（不消费、不续期）；单阶段 `prepare*` 支持无状态探查或临时 `previewId` 即时释放（M135-4） |
| `apps/desktop/src/main/ai/mcp/registry.ts` | `DOMAIN_FACTORIES` 追加 `changePreview`、`EXPECTED_TOOL_ORDER` 末尾追加 `'ops_change_preview'`（不改动 `0..124`） |
| `apps/desktop/src/main/ai/mcp/tools/context.ts` | `AgentApprovalInput` 引用 `preview?: ChangePreviewSummary`、`planHash?: string`；`guarded` 对 `ops_change_preview` 清空入参并写主 `connectionId` + 预演元数据审计；`guardedWrite` 识别统一 `ChangeNoopReceipt` |
| `apps/desktop/src/main/ai/engine.ts` | 校验并透传 `preview`、权威 `planHash` / `previewHash`、`actionHash`；写工具审批前阻断时标记 `preApprovalBlocked`（M135-5） |
| `apps/desktop/src/main/ai/agent-task/acp-outcome.ts` | 泛化 `unchangedTarget`；`reviewAcpEvents` 仅当 `!result.ok && result.preApprovalBlocked` 时豁免「缺少本次变更审批编号」，`ok === true && write && !approvalId` 永不豁免（M135-5） |
| `apps/desktop/src/main/ai/agent-task/acp-cycle.ts` | 1）`repeatable` 追加 `'ops_change_preview'`；<br>2）`finishUnchanged` 扩展 `fileVerified = true` 至 `ops_sftp_write` / `ops_file_apply` / `ops_file_restore`（M135-5）；<br>3）`AcpCycle.finish` 遇 `preApprovalBlocked`（`'conflict' \| 'policy_denied' \| 'hard_blocked'`）时将真实阻断原因保留写入 `this.blocked`，不覆写为通用的「变更失败或回执不完整，请核对原记录，禁止重放」（R135-1） |
| `apps/desktop/src/main/ai/cross-module.ts` | 纯「预演 / dry-run」（不伴随「并执行/然后执行」）纳入 `readOnlyLocked`（M135-3），并补充先预演、尊重 `noop` 与冲突提示词 |
| `apps/desktop/src/main/ai/mcp/tools/{ssh,maintenance,docker,deployment,database,kube,k8s-graph,llm-deploy,inspection,project,lb,release,fault,workflow}.tools.ts` & `tools/ssh-guard.ts` | 复用 `resolveEffectiveDeniedTools`；Tier 1 写工具接入 7 步管线（`noop` 短路、冲突阻断、`preview`/`planHash` 注入、锁内 `verifyBeforeCommit`）；Tier 2 接入统一 `ChangePreviewSummary` 审批摘要与基础冲突归一化（**均不改工具名、描述、schema**） |
| `apps/desktop/src/renderer/src/components/ai/ApprovalDialog.tsx` | 当 `request.preview` 存在时嵌入 `<ChangePreviewBlock preview={request.preview} />`，缺省完全回退原 `detail`（M135-7） |
| `apps/desktop/src/main/ai/mcp/{registry.test.ts, tool-contract.test.ts, __snapshots__/tool-contract.test.ts.snap}` | 独立分支更新工具总数 `125 → 126`、`changePreview: 1`；验证 `0..124` 哈希零变化（合入 118 后总数为 `128`） |

---

## 5. 分阶段实施步骤（按 `docs/开发规范.md` 固定顺序）

1. **步骤 1（共享契约冻结）**：创建 `shared/contracts/change-preview.ts`，扩展 `ai.ts` / `agent-task.ts`（`preview?`、`preApprovalBlocked?`），导出至 `shared/api.ts`。
2. **步骤 2（纯模型、联动禁用与只读锁/池准备）**：实现 `change-preview.model.ts`、`governance.model.ts` 的 `resolveEffectiveDeniedTools`、`deployment-lock.ts` 的 `getDeploymentLockStatus`、各私有计划池只读 `peekPlan` 与单阶段探查即时释放。
3. **步骤 3（核心预演服务与 40 工具适配）**：实现 `change-preview.service.ts`（内存票据池、多连接提取、8 类冲突管线、Tier 1 22 工具深度适配器含 Q6 保守 DB 与清理安全前置校验、Tier 2 18 工具摘要包装、`verifyBeforeCommit`）。
4. **步骤 4（MCP 注册与运行时 7 步管线联动）**：新建 `change-preview.tools.ts` 并在 `registry.ts` 末尾追加 `ops_change_preview`；联动更新 `context.ts`、`engine.ts`、`agent-task.service.ts`（64 位 hex 脱敏豁免）、`acp-outcome.ts`、`acp-cycle.ts`、`cross-module.ts` 与各写工具接入点。
5. **步骤 5（独立纯组件与旧弹窗嵌入）**：新建 `ChangePreviewBlock.tsx`，在 `ApprovalDialog.tsx` 中嵌入并验证回退兼容。
6. **步骤 6（全量单测、防耗尽与工程门禁）**：补齐全部新增单测（含连调 40 次防耗尽、64 位哈希防误脱敏、全量联动禁用、`preApprovalBlocked` 正反用例），实跑 `npm run typecheck`、非集成全量单测与隔离构建 `opswharf-135/build`。
7. **步骤 7（按 `118 → 135 → 144` 合流联调与船检验收）**：完成真机与 144 合流联调后交船检出具 `test-report.md` 并同步更新索引文档。

---

## 6. 测试与验证方案

1. **纯函数与脱敏单测（`change-preview.model.test.ts`）**：哈希确定性、12 位修订摘要、canary 凭据/注入隔离、32 KiB/16 KiB 裁剪不丢安全字段。
2. **服务层与防池耗尽单测（`change-preview.service.test.ts`）**：
   - 22 核心适配器正向预演、精确 `noop`（含 Q6 保守 MySQL/PG & Redis 仅 `DEL`、`ops_storage_cleanup` 先校验归属/非受保护再判 `noop`）与 8 类冲突；
   - **M135-4 专项**：连续调用 `ops_change_preview` **40 次**不耗尽任何写预览池，且既有合法 `planId` 未被消费、TTL 未被延长；
   - 锁内 `verifyBeforeCommit` 防 TOCTOU 漂移阻断。
3. **MCP 契约、权限与事件收口单测（`change-preview-tool.test.ts`、`registry.test.ts`、`tool-contract.test.ts`、`deployment-governance.test.ts`、`cross-module.test.ts`）**：
   - `0..124` 既有工具契约快照哈希零变化、写工具保持 `40`；
   - 多连接范围校验、审计含主 `connectionId` 与 `preview:<uuid>`、`cross-module` 纯预演/dry-run 入 `readOnlyLocked`；
   - `resolveEffectiveDeniedTools` 全部联动规则 + Q4 禁用工具预演返回 `policy_denied (blocking)`；
   - `agent-task.service` 64 位 hex `actionHash`/`planHash` 含手机号/身份证数字片段时不被脱敏破坏；
   - `reviewAcpEvents` 仅 `!ok && preApprovalBlocked` 豁免缺审批号、`ok === true && write && !approvalId` 永不豁免；`finishUnchanged` 覆盖 `ops_sftp_write` / `ops_file_apply` / `ops_file_restore`。
4. **组件与工程门禁**：`ChangePreviewBlock.tsx` 与 `ApprovalDialog.tsx` 正反场景渲染验证；`npm run typecheck`、非集成全量 `vitest run`、隔离构建 `opswharf-135/build`。

---

## 7. 风险与回退方案

| 风险 | 影响 | 缓解措施 |
|---|---|---|
| 误判 `noop` 导致应执行的变更被跳过 | 用户期望未生效 | 严格执行零误判四铁律 + Q6 保守数据库边界 + `ops_storage_cleanup` 先校验归属/非受保护路径再判 `noop` |
| 独立预演耗尽写预览池或误消费 `planId` | 阻断正常写审批 | M135-4 强制 `peekPlan`（不消费、不续期）+ 单阶段无状态/即时释放 + 连调 40 次单测回归守卫 |
| `preApprovalBlocked` 豁免被滥用导致无审批写入逃逸 | 严重安全漏洞 | M135-5 硬性约束仅 `!result.ok && preApprovalBlocked` 可豁免，`result.ok === true && write && !approvalId` 永不豁免并配负向单测 |
| 64 位 SHA-256 哈希命中手机号正则被破坏 | 审批/审计哈希校验失败 | M135-2 在 `agent-task.service.ts` 对 `/^[a-f0-9]{64}$/i` 的 `actionHash`/`planHash` 精确豁免并配单测 |
| 118/135/144 并行分支合并冲突或破坏 `0..124` 快照 | 契约测试失败或功能冲突 | 严格执行 `118 → 135 → 144` 合入顺序、冻结 `ChangePreviewSummary` 与 `ChangePreviewBlock.tsx`、统一 7 步管线 |

**回退方案**：
- 135 全部新能力集中在 `change-preview.*` 服务、只读工具 `ops_change_preview` 与独立纯组件 `ChangePreviewBlock.tsx`，`AiApprovalRequest.preview?` 与 `preApprovalBlocked?` 均为纯可选向后兼容字段；
- 如遇紧急回退，撤回 `changePreview` 注册与写路径接入点即可无损退回基线，不影响既有 125 工具、40 写工具治理与持久化数据。

---

## 8. 拍板状态确认

`spec.md` 第 11 节已全部收敛 Q1–Q6 与 M135-1～M135-7，**当前无残留待决项**，经复审确认后即可直接进入阶段二编码。
