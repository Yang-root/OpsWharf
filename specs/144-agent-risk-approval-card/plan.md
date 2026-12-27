# 144 实施计划（144-agent-risk-approval-card）

> 状态：阶段一规格定稿版（已闭合 M144-1～M144-8、复审收口 R144-1～R144-3、全部建议项与 Q1–Q7 拍板口径，无残留待决项）  
> 基线：`develop@2ee0572`（分支 `Yang-root/144-agent-risk-approval-card`）  
> 合入顺序：**`118 → 135 → 144`**（后合入分支末尾追加新工具，严禁改动 `0..124` 工具顺序与哈希；144 本身新增 0 个 MCP 工具）  
> 约束：严格遵循 `View → Controller → Service → Model → Connector` 单向分层；阶段一不改业务代码、不建 `test-report.md`、不执行 `git add` / `git commit` / `git push`。

---

## 1. 135 + 144 统一冻结 7 步审批与执行管线

为保证 `135-agent-change-preview-idempotency` 与 `144-agent-risk-approval-card` 无缝衔接、零重复逻辑与零安全绕过，双方共同冻结以下 7 步主进程管线顺序：

```text
Step 1 [范围、意图与治理预检]（engine.ts scopedTools + context.ts）
  validateTaskScope(task)（核对目标与完整修订）→ taskWriteBlock() 只读/草稿禁写 → 114 isWriteToolDenied → cycle.start()
     │
     ▼
Step 2 [前置硬拒绝拦截 · 144]（engine.ts:750-780 scopedTools，tool.handler 之前）
  RiskPolicyEngine.evaluateHardBlock(全入参递归扫描 + 5 大类硬拒绝[含 find / -delete] + 冻结的 RiskPolicyProvider 链 [fail-closed])
  └─ 命中 → 不弹卡、零执行、写 hard_blocked 审计（AsyncLocalStorage 自动合入）与 tool_result(preApprovalBlocked: 'hard_blocked') / approval(hard_blocked) 事件、推 approval_blocked、置 cycle.blocked
     │
     ▼
Step 3 [变更预演与幂等/冲突检查 · 135]（tool.handler + approval-preview.adapter.ts）
  生成或回退适配 135/spec.md §5.1 唯一 ChangePreviewSummary（旧工具产出 source: 'tool_preview' + 单条 untrusted: true 的 ChangeDiffItem）
  └─ status === 'noop' → 返回 ChangeNoopReceipt 免变更收口；conflicts 含 severity==='blocking' → 前置阻断；产出 previewPlanHash/previewHash，144 计算 actionHash 置于审批请求
     │
     ▼
Step 4 [双轨风险裁决 · 144]（risk-policy.ts + risk-assessment.ts）
  40 工具静态风险表 + 递归多连接（含 backends[].connectionId 与 applicationId/eventId 反查）最严环境归并（prod > unknown > test > local）+ 内容规则 → staticRisk
  零延迟确定性生成（或 ≤3s 可选异步只读润色，不降级）→ finalRisk = max(staticRisk, aiRisk)
  判定 requiresProdConfirm（prod 或 isHighOrCriticalRisk 恒 true）与 sessionGrantEligible（非生产低/中且非不可逆）
     │
     ▼
Step 5 [授权裁决 · 144]（session-approval.store.ts + engine.ts askApproval）
  ├─ 命中有效 SessionApprovalGrant（7 元组含 taskPlanHash + maxHits=10 + 继承 maxRisk + 重跑策略引擎/治理/fullTargetRevision）
  │    └─► auto_allowed_session 快速路径：写 attempt.approvalId + recordAcpApproval + 推 approval_resolved(autoMatched:true) + approval_grants
  └─ 未命中 → 推送对话内 AgentApprovalCard（60s 主进程 timedOut:true + .unref() 定时器）
       ├─ allow_once / allow_session（仅合规低/中非生产可逆）→ 进入 Step 6
       ├─ denied / timeout → 零执行 + 置 cycle.blocked 停后续写 + 落审计
       └─ revise(+reviseFeedback 脱敏不可信块) → 零执行 + AcpCycle 进入 revisionMode（允许只读预演/探查，仍禁写）
     │
     ▼
Step 6 [执行前 TOCTOU 二次复验（锁前 + 锁内）· 135 + 144]（engine.ts requestAgentApproval + withDeploymentLock）
  ① 锁前复核（engine.ts requestAgentApproval 返回前）：复核 validateTaskScope、fullTargetRevision、taskPlanHash、previewPlanHash、actionHash、signal 与治理策略
  ② 锁内复核（withDeploymentLock 锁内执行写连接器前）：调用 135 verifyBeforeCommit 复验目标完整修订、基线状态与 previewHash/planHash 未漂移
  └─ 锁前或锁内任一漂移 → 零执行并报错「预演计划或操作内容已变化，审批已失效」
     │
     ▼
Step 7 [受控执行、验活与脱敏审计收口 · 114 + 116 + 144]（context.ts + engine.ts:724 + acp-outcome.ts）
  执行写操作并核对真实回执；engine.ts:724 audit 回调从 AsyncLocalStorage 自动合入 approvalLevel/双风险/grantId/hardBlockRuleId 及
  受防误伤保护的 64 位 hex planHash/actionHash/previewHash；reviewAcpEvents 识别 preApprovalBlocked: 'hard_blocked' 与 revised，无缺审批号误报
```

---

## 2. 现有实现核对（复用 / 缺口与精确改造点）

| 现有模块与路径 | 已有能力（直接复用） | 144 缺口与精确改造点 |
|---|---|---|
| `apps/desktop/src/shared/contracts/change-preview.ts`（135 共享）<br>`apps/desktop/src/shared/contracts/ai.ts`<br>`apps/desktop/src/shared/contracts/agent-task.ts`<br>`apps/desktop/src/shared/contracts/desktop.ts` | 已有 `AiApprovalRequest` / `AiApprovalInput` / `AiAuditRecord` / `AgentTaskApprovalRequest` / `AiEvent` | 1）**M144-1 / R144-1**：直接引用 `135/spec.md §5.1` 的唯一 `ChangePreviewSummary`（`actionHash` 留在 `AiApprovalRequest` / `AgentTaskApprovalRequest`）；同步扩展 `AgentTaskApprovalRequest` 可选结构化字段对齐 `AgentTaskProgress.tsx:504`；<br>2）新建 `shared/contracts/approval.ts`，提供 `isHighOrCriticalRisk(risk)`（**M144-6**）、四级风险、9 类操作、双轨评估、会话授权视图与 3 个新事件；<br>3）`desktop.ts` 追加 2 个白名单 IPC 签名 |
| `apps/desktop/src/main/services/deploy.service.ts` | `deployTargetRevision(connection)`（含 `id/type/host/port/username/hostKeyFingerprint/updatedAt`） | **M144-2**：复用于计算 `fullTargetRevision`，供 7 元组会话授权绑定与每次命中/执行前实时核验 |
| `apps/desktop/src/main/ai/policy.ts` | `decidePermission`、`classifyApprovalRisk`、`pickPermissionOption` | 保持原纯函数零破坏，在其之上新建统一 `RiskPolicyEngine` |
| `apps/desktop/src/main/ai/engine.ts` | `scopedTools`（L750–780）、`audit` 回调（L724）、`execution` `AsyncLocalStorage`、`requestAgentApproval`、`askApproval`、`respondApproval`、重规划路径（L1100）、`setPolicy`（`engine.ts:1270`） | 1）**M144-4 / R144-3**：在 L750–780 `scopedTools`（`validateTaskScope` 与 `cycle.start` 之后、`tool.handler` 之前）前置 5 类硬拒绝，并记 `tool_result(preApprovalBlocked: 'hard_blocked')`；<br>2）**M144-2 / R144-3**：接入 `SessionApprovalStore`、`auto_allowed_session` 快速路径写 `attempt.approvalId` + `recordAcpApproval` + 推事件；在重规划（L1100 / `syncAcpTodos`）与策略收紧（`engine.ts:1270` `setPolicy`）即刻失效授权（`revokeByDeniedTools` 复用 `resolveEffectiveDeniedTools`）、写 `approval:revoke` 审计并推 `approval_grants`；<br>3）**M144-5**：60s 定时器显式传 `timedOut: true` 且 `.unref()`；审批元数据写入 `this.execution` `AsyncLocalStorage`，由 L724 `audit` 回调自动合入（零改 40 工具签名）；<br>4）**M144-7**：`listApprovalGrants` / `revokeApprovalGrant` 强校验 `sender === this.owner` 并锁定当前活跃 `agentSessionId` |
| `apps/desktop/src/main/ai/agent-task/acp-cycle.ts`<br>`apps/desktop/src/main/ai/agent-task/acp-outcome.ts` | `AcpCycle`、`reviewAcpEvents` | 1）**M144-5**：`AcpCycle` 新增 `revisionMode` 允许退回后只读预演/探查（仍禁写），`reviseFeedback` 脱敏截断标不可信数据块；<br>2）**M144-8**：`reviewAcpEvents` 显式收敛 `hard_blocked`（不追加缺审批号误报）与 `revised` |
| `apps/desktop/src/main/services/agent-task.service.ts` | `recordAcpApproval`、`approve`、`recordEvent`（L942 哈希保护） | 1）**M144-5**：内部运行时 `approve` 一期明确拒绝 `allow_session`；<br>2）**M144-8**：扩展 L942 逻辑同时保护合法 64 位 hex 的 `planHash`、`actionHash`、`previewHash` 免受手机号脱敏误伤 |
| `apps/desktop/src/main/ai/audit-format.ts`<br>`apps/desktop/src/main/ai/governance-overview.ts` | `safeAuditEntry`、`formatAuditLine`、`buildAuditCsv`、`summarizeGovernance` | 1）**M144-8**：`safeAuditEntry` 对 64 位 hex `planHash`/`actionHash`/`previewHash` 免受脱敏误伤，保留并脱敏 144 新增可选字段（空值不输出）；<br>2）**Q4**：CSV 保持 12 列头，审批列按 6 级展示中文标签并兼容旧记录 |
| `apps/desktop/src/main/controllers/ai.controller.ts`<br>`apps/desktop/src/preload/index.ts` | 现有 `ai:*` IPC 与 preload 白名单 | **M144-7**：注册 `ai:listApprovalGrants`、`ai:revokeApprovalGrant` 并传 `event.sender` 校验归属 |
| `apps/desktop/src/renderer/src/App.tsx` | 全局 `keydown`（L112 按 `Esc` 收起 AI 面板）、`<AgentApprovalHost />` | **M144-6 / Q3**：待审批期间按 `Esc` 不触发 `setAiCollapsed(true)`；`AgentApprovalHost` 升级为仅 AI 面板收起/非 Agent 页时的非阻塞顶部提醒条 |
| `apps/desktop/src/renderer/src/stores/ai.store.ts`<br>`apps/desktop/src/renderer/src/stores/agent-task.store.ts` | `approval`、`respondApproval`、`schedulePersist`、`trimMessages` | **M144-7**：`approvalGrants` 仅内存永不落 `localStorage`；`AiMessage.approvals` 持久化前清洗为最小脱敏终态回执（丢弃 `pending` 与大段 diff/脚本/反馈原文） |
| `apps/desktop/src/renderer/src/components/ai/` | `ApprovalDialog.tsx`、`AiMessage.tsx`、`AiPanel.tsx`、`AgentTaskProgress.tsx`、`AiGovernancePopover.tsx`、`AiAuditDialog.tsx`、`ChangePreviewBlock.tsx`（135 抽离） | **M144-1 / M144-6 / 建议项**：新建 `AgentApprovalCard.tsx`（复用 `ChangePreviewBlock.tsx`、诚实标题、≤1s 禁允许、统一 `isHighOrCriticalRisk`）与 `SessionApprovalGrantsBar.tsx`（展示 `hitCount/maxHits` 与剩余分钟）；接入 `AiMessage`、`AgentTaskProgress`、`AiGovernancePopover` 与 `AiAuditDialog` |

---

## 3. 总体架构与分层映射

严格遵循 `View → Controller → Service → Model → Connector` 单向依赖：

```text
[View / src/renderer]
  App.tsx (修复 L112 Esc 冲突 + 非阻塞顶部审批提醒条 ApprovalBannerHost)
  AiPanel.tsx ──► SessionApprovalGrantsBar.tsx (hitCount/maxHits + 剩余分钟 + 一键撤销)
       ├──► AiMessage.tsx ──► AgentApprovalCard.tsx ──► ChangePreviewBlock.tsx (复用 135 纯组件)
       ├──► AgentTaskProgress.tsx ──► AgentApprovalCard.tsx (内部运行时复用，一期禁 allow_session)
       ├──► AiGovernancePopover.tsx (复用治理浮层展示并撤销会话授权)
       └──► AiAuditDialog.tsx (6 级授权标签与双风险徽标)
        │  仅经 preload 白名单 IPC（ai:approval, ai:listApprovalGrants, ai:revokeApprovalGrant, ai:event, agentTask:*）
        ▼
[Preload / src/preload]
  index.ts (白名单转发，不透传 ipcRenderer)
        │
        ▼
[Controller / src/main/controllers]
  ai.controller.ts (传 event.sender 校验归属，不信任渲染层 sessionId)
  agent-task.controller.ts (校验 approve 扩展参数)
        │
        ▼
[Service & AI Runtime / src/main/ai & src/main/services]
  ai/engine.ts (7 步管线编排、scopedTools 前置硬拒绝、AsyncLocalStorage 审计自动合入、.unref() 60s 定时器、重规划/策略失效钩子)
  ai/risk-policy.ts (40 工具静态映射表、递归多连接最严环境归并、5 类抗绕过硬拒绝、冻结/禁覆盖/fail-closed 扩展点)
  ai/risk-assessment.ts (双轨裁决 max(static, ai)、零延迟确定性生成、可选 ≤3s 异步只读润色钩子)
  ai/approval-preview.adapter.ts (135 ChangePreviewSummary 透传校验与既有 40 工具适配)
  ai/session-approval.store.ts (纯内存 7 元组[含 taskPlanHash] + maxHits=10 + 非不可逆 + 8 类失效)
  ai/agent-task/acp-cycle.ts & acp-outcome.ts (revisionMode + 不可信反馈块 + reviewAcpEvents 收敛)
  services/agent-task.service.ts (任务审批事件 + 64 位 hex 哈希免误伤 + 内部运行时一期禁 allow_session)
        │
        ▼
[Model / src/main/models & ai/audit*]
  ai/audit-format.ts & ai/audit.ts (6 级 approvalLevel + 双风险 + 撤销审计 + 12 列 CSV 兼容 + 64 位 hex 保护)
  models/connection.repository.ts (提供连接完整修订 deployTargetRevision)
  models/agent-task.repository.ts (SQLite 任务事件)
```

---

## 4. 关键技术设计细节

### 4.1 `RiskPolicyEngine`（M144-3 + M144-4）

- **40 工具静态表强校验**：`WRITE_TOOL_STATIC_POLICY: Record<WriteToolName, WriteToolStaticPolicy>` 与 `WRITE_TOOLS` 共享工具名联合类型（编译期约束 + 单测运行期强断言等于 `DENIABLE_WRITE_TOOLS`）。
- **多连接递归归并（含实体反查）**：`extractConnectionIds(input, extraIds)` 深度遍历对象与数组提取全部连接 ID（含 `backends[].connectionId`），并按 `applicationId` / `eventId` 从本地仓储反查关联连接，查询 `readConnections()` 后按 `ENV_SEVERITY = { prod: 4, unknown: 3, test: 2, local: 1 }` 取最大值；若 `maxEnv === 'prod'`，无视 `policy.requireProdConfirm`，恒定 `staticRisk >= 'high'`、`requiresProdConfirm = true`、`sessionGrantEligible = false`。
- **全入参递归扫描与抗绕过预处理**：
  - 递归收集 `input` 中所有字符串（深度上限 8，单字段截断前按块扫描防超长绕过）；
  - 对命令/脚本同时检测原始文本与「去反斜杠/引号拆分 + 折叠空白」归一化文本；对 SQL 检测「剥离 `/*...*/` 块注释 + 折叠空白」归一化文本；
  - 完整覆盖：进程替换 `<(curl/wget ...)`、解码直执 `base64 -d | sh`、`rm -r -f /` / `rm --recursive --force /`、`find / -delete`、`nft flush ruleset`、`> /dev/sda`、`DR/**/OP DATABASE`；
  - `hb.injection.*` 不含 `ops_\w+`，防止工具名误杀。
- **扩展点防篡改**：`registerRiskPolicyProvider` 校验 `frozen === false` 且 `!providers.has(p.id)`；`aiEngine.doStart()` 装配完成后立即调用 `freezeRiskPolicyProviders()`；评估时包裹 `try/catch`，任何异常直接返回 `hardBlocked: true`（`hb.provider_error.<id>`，fail-closed）。

### 4.2 `SessionApprovalStore`（M144-2）

- **7 元组与额度**：`sessionId` + `taskId` + `connectionId` + `fullTargetRevision`（`deployTargetRevision`）+ `category` + `scopeFingerprint` + `taskPlanHash`；附加 `maxRisk`（继承自创建时的 `finalRisk`）、`maxHits = 10`、`hitCount`、`expiresAt`（`min(now + 15min, taskRemainingMs)`）。
- **单次防漂移与任务级绑定分离**：单次执行前后防漂移严格核对 `previewPlanHash` + `actionHash` + `fullTargetRevision`；会话授权是否跨步骤命中绑定任务级 `taskPlanHash`，重规划（`engine.ts:1100` 修订或 `syncAcpTodos` 更新计划）导致 `taskPlanHash` 变化即刻全量失效该任务授权。
- **策略收紧失效**：`engine.ts:1270` `setPolicy` 更新策略后，立即调用 `sessionApprovals.revokeByDeniedTools(resolveEffectiveDeniedTools(next))`（复用 `resolveEffectiveDeniedTools` 同步覆盖关联写工具禁用），对失效条目逐条写 `approval:revoke` 审计并推送 `approval_grants`。

### 4.3 `AcpCycle.revisionMode` 与 `AsyncLocalStorage` 审计自动合入（M144-5）

- **`AcpCycle.revisionMode`**：
  - `respondApproval` 收到 `revise: true` 时置 `cycle.revise = true`、`cycle.revisionMode = true`、`cycle.reviseFeedback = sanitizeFeedback(input.reviseFeedback)`、`cycle.blocked = '已退回修改，变更未执行'`；
  - 在 `cycle.start(tool, input, write)` 中：写操作仍被 `writeBlock` 严格禁止；当 `this.revisionMode === true && !write` 时，**放行只读探查与只读预演工具**（不再受 `this.budget.usedReplans && !this.checks.has(checkKey)` 的原失败项限制），使模型能够依据用户修改意见重新读取/预演并产出修订版预览；
  - 提示词注入采用显式不可信数据边界包裹，并在审计与事件中脱敏截断。
- **`AsyncLocalStorage` 自动合入**：
  - `this.execution` 存储结构增加 `approvalMeta?: ApprovalAuditMeta`；
  - 前置硬拒绝、会话自动放行、人工审批结算（`once`/`session`/`denied`/`timeout`/`revise`）均在当前异步上下文写入 `store.approvalMeta`；
  - `engine.ts:724` 的 `audit: (entry) => appendAiAudit({ ...mergeApprovalMeta(entry, this.execution.getStore()?.approvalMeta), sessionId })` 自动补全 6 级 `approvalLevel`、双风险、`grantId`、`hardBlockRuleId`、`planHash`、`actionHash`、`previewHash`，实现**零修改 40 个写工具签名**。

### 4.4 64 位 hex 哈希防脱敏误伤（M144-8）

- 抽离纯函数 `isSha256Hex(value: unknown): value is string`（`typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)`）；
- 在 `agent-task.service.ts:recordEvent`（L942 扩展）对 `approval` 事件中的 `planHash`、`actionHash`、`previewHash` 若满足 `isSha256Hex` 则直接保留原值不被 `sanitizePayload` 手机号脱敏误伤；
- 在 `audit-format.ts:safeAuditEntry` 中对 `planHash`、`actionHash`、`previewHash` 同样走 `isSha256Hex` 白名单直通，不经 `maskSensitive`。

### 4.5 前端交互、持久化清洗与无新增依赖（M144-1 / M144-6 / M144-7）

- **复用现有依赖**：直接使用仓库已安装的 `react-aria-components@^1.23.0` 与 `lucide-react@^1.80.0`，不引入新依赖。
- **`ChangePreviewBlock.tsx` 复用**：`AgentApprovalCard.tsx` 直接引入 135 抽离的 `ChangePreviewBlock.tsx` 渲染 `ChangePreviewSummary`；144 在 `135` 之后合入（`118 → 135 → 144`），保证编译与运行时零重复。
- **诚实标题与边界防竞态**：`aiSource === 'heuristic_fallback'` 固定显示「确定性规则与预演风险评估」；1s 倒计时 tick 检测到 `remainingMs <= 1000` 即刻禁用「允许一次」「本次对话允许」按钮。
- **`localStorage` 清洗**：`ai.store.ts` `trimMessages` 将 `message.approvals` 过滤掉所有 `state === 'pending' | 'submitting'`，并对终态条目白名单裁剪仅保留 `{ approvalId, title, toolName, category, finalRisk, level, autoMatched, resolvedAt, ruleId }`；`approvalGrants` 从不进入 `schedulePersist`。

---

## 5. 文件影响清单（阶段二实施范围）

### 5.1 新增文件

| 文件路径 | 层级 | 职责 |
|---|---|---|
| `apps/desktop/src/shared/contracts/approval.ts` | Shared | 四级风险、`isHighOrCriticalRisk`、9 类操作、双轨评估、会话授权视图、卡片事件（引用 `change-preview.ts` 的 `ChangePreviewSummary`） |
| `apps/desktop/src/main/ai/risk-policy.ts` | Main / AI Service | 40 工具静态映射表、递归多连接环境归并、5 类抗绕过硬拒绝、`RiskPolicyProvider`（冻结/禁覆盖/fail-closed） |
| `apps/desktop/src/main/ai/risk-assessment.ts` | Main / AI Service | 双轨裁决 `max(staticRisk, aiRisk)`、零延迟确定性风险说明与可选 ≤3s 异步只读润色钩子 |
| `apps/desktop/src/main/ai/approval-preview.adapter.ts` | Main / AI Service | 135 `ChangePreviewSummary` 透传校验、既有 40 工具回退适配（`source: 'tool_preview'` + 单条 `untrusted: true` 的 `ChangeDiffItem`）与 `actionHash` 计算 |
| `apps/desktop/src/main/ai/session-approval.store.ts` | Main / AI Model | 纯内存 7 元组（含 `taskPlanHash`）+ `maxHits = 10` + 非不可逆准入 + 8 类失效 |
| `apps/desktop/src/renderer/src/components/ai/AgentApprovalCard.tsx` | View | BoardUI v2 + React Aria 对话内卡片（复用 `ChangePreviewBlock.tsx`、诚实标题、≤1s 禁允许、统一 `isHighOrCriticalRisk`） |
| `apps/desktop/src/renderer/src/components/ai/SessionApprovalGrantsBar.tsx` | View | 当前任务活跃授权条（展示 `hitCount/maxHits` 与剩余分钟、一键撤销/全部撤销） |
| `apps/desktop/src/main/ai/risk-policy.test.ts` | Test | 40 工具全覆盖强断言、多连接环境归并、5 类抗绕过硬拒绝、`ops_\w+` 不误杀、Provider 冻结/禁覆盖/fail-closed 单测 |
| `apps/desktop/src/main/ai/session-approval.store.test.ts` | Test | 7 元组绑定、`reversibility !== 'irreversible'`、`maxHits=10`、继承 `maxRisk`、生产/高危/极高拒接、8 类失效单测 |
| `apps/desktop/src/main/ai/approval-preview.adapter.test.ts` | Test | `ChangePreviewSummary` 透传、`'blocking'` 冲突阻断、`previewPlanHash`/`actionHash` 一致性与漂移拦截单测 |
| `apps/desktop/src/renderer/src/components/ai/AgentApprovalCard.test.tsx` | Test | 卡片 6 区、诚实标题、≤1s 禁用、四级风险与 `isHighOrCriticalRisk` 二次确认、`Esc`/退回反馈与 `localStorage` 清洗单测 |
| `apps/desktop/scripts/smoke-approval-card.cjs` | Smoke | Electron 桌面端浅/深色主题、窄屏 320px、顶部提醒条与 `Esc` 不收起 AI 面板冒烟走查 |

### 5.2 联动修改文件

| 文件路径 | 精确改动点 |
|---|---|
| `apps/desktop/src/shared/contracts/change-preview.ts`（135 提供）<br>`apps/desktop/src/shared/contracts/ai.ts`<br>`apps/desktop/src/shared/contracts/agent-task.ts`<br>`apps/desktop/src/shared/contracts/desktop.ts`<br>`apps/desktop/src/shared/api.ts` | 对齐 `ChangePreviewSummary`（`source?`、`'blocking' \| 'warning'`、`previewHash?`）；导出 `approval.ts`；扩展 `AiApprovalRequest`、`AgentTaskApprovalRequest`、`AiApprovalInput`、`AiAuditRecord`、`AiEvent`；`desktop.ts` 新增 2 个授权管理 IPC 签名 |
| `apps/desktop/src/preload/index.ts` | 白名单暴露 `ai.listApprovalGrants` 与 `ai.revokeApprovalGrant` |
| `apps/desktop/src/main/controllers/ai.controller.ts`<br>`apps/desktop/src/main/controllers/agent-task.controller.ts` | 注册 2 个授权 IPC 并透传 `event.sender`；校验 `reviseFeedback` 类型与长度 |
| `apps/desktop/src/main/ai/engine.ts` | 接入 7 步冻结管线：L750–780 前置硬拒绝并记 `tool_result(preApprovalBlocked: 'hard_blocked')`、L724 `AsyncLocalStorage` 审计自动合入、`auto_allowed_session` 快速路径、60s `timedOut:true`+`.unref()`、锁前复核 + 锁内 135 `verifyBeforeCommit`、L1100 重规划与 `engine.ts:1270` `setPolicy`（复用 `resolveEffectiveDeniedTools`）即刻失效授权、`event.sender` 归属校验 |
| `apps/desktop/src/main/ai/mcp/tools/context.ts` | 仅扩展 `AgentApprovalInput` 可选元数据（零改 40 工具 `markApproval` 签名） |
| `apps/desktop/src/main/ai/agent-task/acp-cycle.ts`<br>`apps/desktop/src/main/ai/agent-task/acp-outcome.ts` | `AcpCycle` 新增 `revisionMode` 与不可信 `reviseFeedback` 块；`reviewAcpEvents` 显式收敛 `hard_blocked` / `revised` 消除缺审批号噪音 |
| `apps/desktop/src/main/services/agent-task.service.ts` | `recordAcpApproval` 支持新状态与字段；L942 扩展保护 64 位 hex `planHash`/`actionHash`/`previewHash`；内部运行时 `approve` 一期禁 `allow_session` |
| `apps/desktop/src/main/ai/audit-format.ts` | `safeAuditEntry` 保护 64 位 hex 并白名单脱敏 144 可选字段；CSV 保持 12 列头，审批列展示 6 级中文标签并兼容旧记录 |
| `apps/desktop/src/renderer/src/App.tsx`<br>`stores/ai.store.ts`、`stores/agent-task.store.ts`<br>`components/ai/{AiMessage,AiPanel,AgentTaskProgress,ApprovalDialog,AiGovernancePopover,AiAuditDialog}.tsx` | 修 `App.tsx:112` `Esc` 冲突与顶部提醒条；`localStorage` 最小化清洗且不存 `approvalGrants`；全仓替换 `isHighOrCriticalRisk`；接入 `AgentApprovalCard`（复用 `ChangePreviewBlock`）与 `SessionApprovalGrantsBar` |

---

## 6. 分阶段实施顺序与测试验证方案

严格按 `118 → 135 → 144` 合入顺序在 135 合入后推进 144 阶段二编码，单个 spec 内按分层顺序推进：

1. **共享契约与 Preload**（`change-preview.ts` 对齐、`approval.ts`、`ai.ts`、`agent-task.ts`、`desktop.ts`、`api.ts`、`preload/index.ts`）→ `npm run typecheck`。
2. **策略引擎、双轨裁决与 135 适配**（`risk-policy.ts`、`risk-assessment.ts`、`approval-preview.adapter.ts`）→ 跑通 40 工具全覆盖、多连接归并、5 类抗绕过硬拒绝、`ops_\w+` 防误杀、Provider 冻结/fail-closed 与 `ChangePreviewSummary` 单测。
3. **纯内存会话授权管理器**（`session-approval.store.ts`）→ 跑通 7 元组、`reversibility !== 'irreversible'`、`maxHits = 10`、继承 `maxRisk` 与 8 类失效单测。
4. **主进程 7 步管线、修订模式与审计升级**（`engine.ts`、`context.ts`、`acp-cycle.ts`、`acp-outcome.ts`、`agent-task.service.ts`、`audit-format.ts`、`ai.controller.ts`）→ 跑通 `adaptive-engine.test.ts`、`audit-format.test.ts`、`deployment-governance.test.ts`、`tool-contract.test.ts`（`0..124` 哈希零改动）、`registry.test.ts` 及新增集成单测。
5. **前端对话内卡片、交互修复与清洗**（`App.tsx`、`ai.store.ts`、`agent-task.store.ts`、`AgentApprovalCard.tsx`、`SessionApprovalGrantsBar.tsx` 及关联组件）→ 跑通 `AgentApprovalCard.test.tsx` 与 `smoke-approval-card.cjs`。
6. **全量门禁与文档同步**：在 `apps/desktop` 执行 `npm run typecheck`、隔离构建 `npx electron-vite build --outDir "G:\agent运维工具\apps\desktop\node_modules\.cache\opswharf-144\build"`、全量非集成单测 `npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3`，并同步 `docs/规格验收索引.md` 与 `docs/架构调整方案.md`（标注主进程/preload 改动需重启 `npm run dev`）。

---

## 7. 风险与回退方案

| 风险点 | 缓解措施 | 回退方案 |
|---|---|---|
| 135 合入前后接口细微差异 | 严格按 `118 → 135 → 144` 顺序合入，唯一契约 `ChangePreviewSummary` 与纯组件 `ChangePreviewBlock.tsx` 已在联审冻结 | `approval-preview.adapter.ts` 集中封装所有映射，只需调整单文件适配层 |
| `Esc` 与全局快捷键、命令面板、确认弹窗叠加冲突 | 严格按层级优先级：模态弹窗/命令面板 > 退回意见输入框 > 活跃审批卡片/顶部提醒条 > 收起 AI 面板 | 保留按钮点击拒绝，确保核心审批流不受键盘监听影响 |
| 既有 116 测试回归 | 全部既有共享字段、12 列 CSV 头与 125 工具快照 100% 兼容，以 `adaptive-engine.test.ts` + `audit-format.test.ts` + `tool-contract.test.ts` 作硬门禁 | 撤回 `AgentApprovalCard` 挂载与 `engine.ts` 144 接入点即可完整回退至 116 行为，不损伤历史任务 SQLite 与审计 JSONL |
