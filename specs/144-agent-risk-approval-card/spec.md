# 144 Agent 对话内风险审批卡片（144-agent-risk-approval-card）

> 状态：阶段一规格定稿版（已按用户拍板口径 Q1–Q7、「灯塔」联审 M144-1～M144-8 及复审收口项 R144-1～R144-3 与全部建议项逐项闭合，无残留待决项）  
> 基线：`develop@2ee0572`（分支 `Yang-root/144-agent-risk-approval-card`）  
> 合入顺序：`118 → 135 → 144`（后合入分支末尾追加，严禁改动既有 `0..124` 工具契约与哈希；144 本身新增 0 个 MCP 工具）  
> 规划依据：[261224 新功能开发计划](G:/agent运维工具/docs/261224新功能开发计划.md) 第 2 节、A1 节、A11 节、第 5 节与第 6 节  
> 关联规格：[114 部署治理与审计](../114-deployment-governance/spec.md)、[116 自适应输出与受控交付](../116-ai-adaptive-response/spec.md)、[117 SSH Agent 部署大模型](../117-ssh-llm-deploy/spec.md)；共享契约衔接 `135-agent-change-preview-idempotency`（`shared/contracts/change-preview.ts` 与 `ChangePreviewBlock.tsx`）；后续策略扩展衔接 `121-ssh-script-risk-grading`、`122-file-config-cert-tools`

---

## 1. 背景与目标

OpsWharf 已在 114/116/117 建成写工具治理清单（40 个写工具、总工具 125 个）、单次审批绑定、60 秒超时拒绝、生产二次确认与脱敏审计 JSONL 底座。但现网实现存在以下体验与安全治理缺口：

1. **模态阻塞割裂上下文**：现网 `ApprovalDialog.tsx` 使用全屏原生 `<dialog>` 遮罩，审批时挡住工作区（SQL 编辑器、SSH 终端、文件差异）与对话上下文；审批结束后弹窗直接消失，对话流内缺乏结构化授权留痕。
2. **信息展示非结构化**：现网 `AiApprovalRequest` 仅含 `title` / `kind` / `detail`（纯文本）与 3 级风险（`low` / `medium` / `high`），缺少操作类别图标、意图摘要、目标主机/目录/执行用户、前置检查、回滚/验证方式、安全替代建议与 135 预演一致性核验。
3. **缺少受控的低/中风险任务内授权与退回意见**：同一次多步任务内的同类低/中风险可逆变更需重复点击确认；「退回修改」缺少用户反馈透传与只读预演修订模式。
4. **风险判定与硬拒绝未解耦成统一策略引擎**：现网 `policy.ts` 仅按 `kind` + `env` 粗分风险，硬黑名单散落在 `ssh-evidence.ts`（`assertAgentScript`）和 `maintenance.tools.ts` 中，尚未沉淀「确定性静态策略引擎 + AI 辅助评估取更高风险」的双轨裁决模型，也未为 121/122 接管审批前硬黑名单预留不可削弱的统一扩展点。
5. **前置拦截导致任务收口噪音与交互冲突**：写工具在进入审批前被硬规则拒绝时，`acp-outcome.ts` 会追加「缺少本次变更审批编号」等误导性未决提示；同时内联卡片场景下按 `Esc` 会触发 `App.tsx:112` 收起 AI 面板。

本规格目标：

1. **升级为对话内风险审批卡片**：在 116 统一审批底座上，升级为符合 [UI 设计规范（BoardUI 风格）](../../docs/UI设计规范-BoardUI风格.md) 的对话内风险审批卡片，直接复用 135 独立纯组件 `ChangePreviewBlock.tsx`，覆盖完整审查要素、四级风险标色、60 秒倒计时、快捷键与终态留痕。
2. **落地双轨风险裁决与前置硬拒绝底座**：在主进程建立确定性风险策略引擎（`RiskPolicyEngine`），将 5 类灾难性硬拒绝前置至 `engine.ts` `scopedTools` 包装层（`validateTaskScope` 与 `cycle.start` 之后、`tool.handler` 之前），补齐 40 个 `WRITE_TOOLS` 逐一静态风险映射与多连接最严环境归并，强制执行 `finalRisk = max(staticRisk, aiRisk)`，并为 121/122 预留启动冻结、禁覆盖、fail-closed 的单调加严扩展点。
3. **严守「本次对话允许」零妥协安全红线**：严格限定在**当前任务内**、仅非生产低/中风险且 `reversibility !== 'irreversible'`、`maxHits = 10`；7 元组强绑定「`sessionId` + `taskId` + `connectionId` + `fullTargetRevision` + `category` + `scopeFingerprint` + `taskPlanHash`」；每次命中重跑策略引擎、治理策略与完整目标修订；纯内存零落盘，支持随时一键撤销并在任务结束/取消、重规划、范围或修订变化、策略收紧、TTL/次数耗尽或应用重启时即刻失效。
4. **与 135 预演及既有 125 工具无缝冻结衔接**：统一消费 `shared/contracts/change-preview.ts` 的 `ChangePreviewSummary` 唯一契约并复验 `previewPlanHash`/`actionHash`，不新增任何 MCP 工具、不修改既有 40 个写工具签名与前 125 项 MCP 工具快照。

---

## 2. 范围（做 / 不做）

### 做

- **唯一预演契约与共享审批契约**：直接引用 `135/spec.md §5.1` 在 `shared/contracts/change-preview.ts` 冻结的唯一 `ChangePreviewSummary`（`actionHash` 留在 `AiApprovalRequest` / `AgentTaskApprovalRequest`）；新建 `shared/contracts/approval.ts` 定义四级风险（含 `isHighOrCriticalRisk` 统一判定）、9 类操作类别、双轨风险评估、会话授权视图与新事件；同步扩展 `AgentTaskApprovalRequest` 对齐 `AgentTaskProgress.tsx`。
- **主进程确定性风险策略引擎（`RiskPolicyEngine`）**：
  - 内置全量 40 个 `WRITE_TOOLS` 逐一静态风险映射表（单测强断言键集合严格等于 `DENIABLE_WRITE_TOOLS`）与递归多连接最严环境归并（`prod > unknown > test > local`）；
  - 5 大类灾难性硬拒绝前置至 `engine.ts:750-780` `scopedTools` 包装层，全入参递归扫描防绕过，`hb.injection.*` 不含 `ops_\w+` 防误杀；
  - 预留启动后冻结（`freezeRiskPolicyProviders`）、禁同名覆盖、抛错 fail-closed 的 `RiskPolicyProvider` 单调加严扩展点供 121/122 使用；
  - 双轨裁决 `finalRisk = max(staticRisk, aiRisk)`，零延迟确定性生成（预留 `≤ 3s` 可选异步只读润色，永不降级 `staticRisk`）。
- **主进程纯内存会话授权管理器（`SessionApprovalStore`）**：严格任务内 7 元组绑定（第 7 维绑任务级 `taskPlanHash`）、`reversibility !== 'irreversible'`、`maxHits = 10`、继承 `maxRisk`、每次命中重跑防线、`auto_allowed_session` 快速路径完整记账、8 类即刻失效钩子（含重规划与策略收紧）与 `event.sender` 归属校验的 2 个白名单 IPC。
- **统一审批编排、修订模式与审计升级**：
  - 60s 定时器显式 `timedOut: true` 且 `.unref()`；
  - `AcpCycle` 新增 `revisionMode` 允许「退回修改」后执行只读预演/探查（仍禁写），`reviseFeedback` 脱敏截断标不可信数据块；
  - 审批审计元数据经 `AsyncLocalStorage` 由 `engine.ts:724` `audit` 回调自动合入（零改 40 个写工具签名）；
  - `reviewAcpEvents` 显式收敛 `hard_blocked`（不追加缺审批号误报）与 `revised`；保护 64 位 hex `actionHash`/`planHash`/`previewHash` 免受脱敏误伤；
  - 内部 ReAct 运行时 `agentTask:approve` 一期明确禁用 `allow_session`。
- **前端对话内风险审批卡片与交互加固**：
  - 新建符合 BoardUI v2 规范、基于 `react-aria-components` 的 `AgentApprovalCard.tsx` 与 `SessionApprovalGrantsBar.tsx`，直接嵌入 135 独立纯组件 `ChangePreviewBlock.tsx`；
  - 诚实展示 `heuristic_fallback` 标题（「确定性规则与预演风险评估」）、倒计时 `≤ 1s` 前端禁用允许按钮、授权条与治理弹窗展示 `hitCount/maxHits` 与剩余分钟；
  - 修复 `App.tsx:112` 待审批期间按 `Esc` 误收起 AI 面板问题；全仓统一 `isHighOrCriticalRisk(risk)`；
  - `approvalGrants` 永不落 `localStorage`，`AiMessage.approvals` 持久化前仅留脱敏最小终态回执。

### 不做

- **不做无提示的自动审批或「始终允许（`allow_always`）」**：永禁 `allow_always`，严禁跨任务/跨会话/跨重启持久化授权。
- **不新增独立审批中心页面、审批策略配置大页或新导航模块**：全部复用现有 Agent 对话面板、任务进度卡、AI 治理浮层与审计回溯面板。
- **不在 144 放宽既有 109/114 的 `assertAgentScript()` 或 `maintenance.tools.ts` home 路径限制**：留待阶段二 `121-ssh-script-risk-grading` 与 `122-file-config-cert-tools` 经 `RiskPolicyProvider` 接管。
- **不新增/修改/重排前 125 项 MCP 工具契约与快照**：`tool-contract.test.ts` 与 `registry.test.ts` 保持 125 工具、40 写工具哈希 100% 零改动。
- **内部 ReAct 运行时一期不开放 `allow_session`**：留待 `132-react-runtime-real-model` 接入真实模型后再评估。
- **不改变 Copilot 边界，不涉及拓扑 B 内容**。
- **阶段一不编写业务代码、不创建 `test-report.md`、不执行 `git add` / `git commit` / `git push`**。

---

## 3. 用户故事

1. **低/中风险可逆变更审查**：运维人员在测试环境让 Agent 修改配置文件或执行可逆变更，对话流内弹出 BoardUI 风格风险审批卡片（内嵌 `ChangePreviewBlock`），展示操作类别、意图、目标上下文、完整差异、风险裁决与回滚/验证方式；工作区不被全屏弹窗遮挡，确认后可点「允许一次」或「本次对话允许」。
2. **同任务多步同类操作免重复确认且随时可撤**：在测试环境的同一次多步任务中，用户对低/中风险可逆写入点击「本次对话允许」；同任务后续同连接（完整修订不变）、同类别、同 `taskPlanHash`、风险不高于 `maxRisk` 且未超 `10` 次的低/中风险可逆写入自动命中，对话内展示紧凑放行回执条并留审计；任务结束、重规划、策略收紧或用户点「撤销」后即刻失效。
3. **生产与高/极高风险及不可逆操作零妥协**：目标涉及生产连接（含多连接入参任一为生产）、未知环境、高/极高风险或 `reversibility === 'irreversible'` 时，「本次对话允许」不可用；生产与高/极高风险强制逐次勾选二次确认框后方可「允许一次」。
4. **退回修改进入只读修订态**：用户点击「退回修改」并输入反馈（如「把端口改为 8081 并重新预演差异」），操作零执行且停止本轮后续写操作；Agent 收到脱敏隔离的反馈后进入 `revisionMode`，可调用只读探查与预演工具生成修订版方案，仍严禁直接执行写操作。
5. **硬红线前置零容忍拦截**：模型或注入诱发 `rm -rf /`、进程替换 `bash <(curl ...)`、`base64 -d | sh`、`nft flush ruleset`、`> /dev/sda`、SQL 注释混淆毁灭指令、凭据外传或提示注入时，在 `scopedTools` 包装层进入 `tool.handler` 前即被硬拒绝，不弹允许卡片、零执行、写 `hard_blocked` 审计并输出干净拦截警示卡（无「缺少审批编号」误报）。
6. **超时、竞态与漂移防护**：倒计时剩余 `≤ 1s` 前端即禁用允许按钮，60 秒到期主进程自动以 `timedOut: true` 拒绝并停止本轮后续写操作；等待期间若连接完整修订、预演 `previewPlanHash`/`actionHash`、任务范围或治理策略漂移，执行前二次复验强拦截零执行。

---

## 4. 界面与交互规范（对齐 BoardUI v2）

严格遵循 [UI 设计规范（BoardUI 风格）](../../docs/UI设计规范-BoardUI风格.md) 与 React Aria（`react-aria-components`）无障碍交互。

### 4.1 与既有 116 `ApprovalDialog` 的替代与共存策略

| 场景 | 表现策略 | 说明 |
|---|---|---|
| AI 面板展开且处于 Agent 模式（主路径） | **对话内 `AgentApprovalCard` 完全替代 116 模态弹窗** | 锚定在当前助手消息流内（`AgentTaskProgress` / `AgentToolCalls` 下方），不遮挡左侧工作区；收敛后原地保留脱敏终态回执卡 |
| `AgentTaskProgress` 内部 ReAct 运行时审批 | **复用同一个 `AgentApprovalCard` 组件** | `AgentTaskApprovalRequest` 同步扩展可选结构化字段对齐 `AgentTaskProgress.tsx:504`；一期 `sessionGrantEligible` 恒为 `false` |
| 审批到达时 AI 面板已收起 / 停留在 Copilot 或其他模块页 | **顶部非阻塞提醒条 + 一键定位** | 主壳层顶部浮现紧凑 BoardUI 提醒条（含风险徽标、标题、倒计时、「前往审批」「拒绝」），点击「前往审批」自动展开 AI 面板、切至 Agent 模式并平滑滚动定位到待审卡片 |
| 生产 / 高 / 极高风险二次确认 | **卡片内强确认区（无嵌套模态弹窗）** | 使用 React Aria `Checkbox`，统一由 `isHighOrCriticalRisk(risk) || env === 'prod' || requiresProdConfirm` 驱动，未勾选前「允许一次」禁用 |

### 4.2 对话内风险审批卡片结构与展示要素

采用 BoardUI v2 规范：`rounded-[20px]`、1px `--app-line` 暖描边、`--app-panel` 底色、`--app-shadow-card` 多层暖阴影、低饱和 `.chip` 语义标签，完整适配浅色（`#f2f0ec` / `#ffffff`）与深色（`#111110` / `#1a1917`）主题，以及窄屏 AI 面板宽度（最小 `320px` 自动换行无裁切）。

卡片由上至下分 6 个信息区：

1. **头部栏（操作类别 + 意图标题 + 风险/环境/倒计时）**：
   - 左侧：32×32 圆角图标底块（`rounded-xl`，按操作类别选用 `.tone-blue` / `.tone-violet` / `.tone-amber` / `.tone-teal` / `.tone-rose`）+ Lucide 图标 + 操作类别短标签 + 标题。
   - 右侧：四级风险低饱和标签（§4.3）+ 环境标签（`生产` 柔红 / `测试` 柔橙 / `本地` 中性灰 / `环境未知` 柔橙）+ 60 秒实时倒计时胶囊（≤10s 切柔红提示；**≤1s 显示「即将超时…」并禁用允许按钮**）或终态徽标。
   - 2px 倒计时进度细条沿头部底边平滑缩减，视觉同步主进程 `expiresAt`。
2. **意图摘要与目标上下文条**：
   - 自然语言意图摘要（`intentSummary`）：1–2 句说明「在哪个目标上做什么、目的为何」。
   - 目标元信息网格（窄屏折行）：目标主机/连接名（多连接时列示数量与最严环境）、工作目录/目标路径、执行用户、超时时间、135 预演一致性标记（`预演哈希已绑定`）。
3. **精确操作与变更预演区（直接复用 `ChangePreviewBlock.tsx`）**：
   - 嵌入 135 抽离的独立纯展示组件 `ChangePreviewBlock.tsx`，渲染 `135/spec.md §5.1` 冻结的 `ChangePreviewSummary`（结构化 `ChangeDiffItem[]` 命令/脚本/SQL/unified diff 高亮、幂等态 `status === 'noop'` / `ChangeNoopReceipt`、`'blocking' | 'warning'` 冲突提示、受影响对象清单、前置检查结果、复制与展开全文）。
   - 无 135 预演时由 `approval-preview.adapter.ts` 回退适配旧工具产出符合 135 结构的 `ChangePreviewSummary`（`source: 'tool_preview'`、单条 `ChangeDiffItem` 且显式标记 `untrusted: true`），保证渲染链路唯一、零重复 UI。
4. **风险评估与确定性裁决区（诚实标题）**：
   - 分区标题按 `assessment.aiSource` 诚实展示：
     - `aiSource === 'heuristic_fallback'` → **「确定性规则与预演风险评估」**（严禁伪装成实时大模型评估）；
     - `aiSource === 'model'` → **「AI 风险评估（确定性规则复核）」**。
   - 当 `elevatedByStaticRule === true`（`staticRisk > aiRisk`）时，显式展示一行强调提示：「确定性安全策略已将风险定级为【X】（高于 AI 评估【Y】）」。
   - 展示：风险理由（`reasons`）、影响范围（`impactScope`）、前置检查（`precheckSummary`）、回滚与验证方式（`rollbackStrategy` / `verifyStrategy`，`reversibility === 'irreversible'` 醒目标注「不可自动回滚 · 禁止记住授权」）、更安全替代建议（`saferAlternatives`，可折叠）。
   - 校验指纹尾注（React Aria `Disclosure` 默认折叠）：完整 `planHash`（任务级）、`previewHash`/`previewPlanHash`、`actionHash`、`approvalId`、`taskId` / `stepId`、`fullTargetRevision` 短摘要。
5. **高危 / 极高 / 生产二次确认区（条件显示）**：
   - 当 `requiresProdConfirm === true || env === 'prod' || isHighOrCriticalRisk(risk)` 时强制显示 React Aria `Checkbox`：
     `我已核对[生产环境]目标主机、完整操作内容、影响范围与回滚/验证条件`
   - 附说明：「生产环境与高/极高风险禁止记住授权，必须逐次确认。」
6. **交互按钮区（React Aria `Button`）**：
   - `待审批（pending）` 状态：
     - **允许一次**（`.btn-primary`，快捷键 `Ctrl+Enter` / `Cmd+Enter`；当 `busy || remainingMs <= 1000 || (needsSecondConfirm && !confirmed)` 时禁用）；
     - **本次对话允许**（`.btn-secondary`，仅当 `sessionGrantEligible === true` 时显示；当 `busy || remainingMs <= 1000` 时禁用；Tooltip 标明「仅限当前任务 · 连接 X · 类别 Y · 最多 10 次 · 随时可撤」）；
     - **退回修改**（`.btn-ghost`，展开一行可选反馈输入框 + 「确认退回」「取消」；提交后零执行并进入 `revisionMode`）；
     - **拒绝**（低饱和危险样式 `.btn-ghost text-danger`，快捷键 `Esc` 立即拒绝）。
   - **自动放行回执态（`auto_allowed_session`）**：紧凑单行卡片，展示操作类别、意图、目标、「命中本次对话允许（已用 N/10 次）」与一键「撤销」按钮。
   - **硬拦截态（`hard_blocked`）**：柔红左饰条只读警示卡，展示命中规则 ID、拦截原因与安全替代建议，**无任何允许按钮**。

### 4.3 四级风险视觉映射（BoardUI 低饱和语义色）

| 风险等级 | 中文标签 | 语义 Token | 允许「本次对话允许」 | 强制二次确认 |
|---|---|---|---|---|
| `low` | 低风险 | `--app-success-bg` / `--app-success` | 允许（仅非生产且非不可逆） | 否（生产仍强制） |
| `medium` | 中风险 | `--app-info-bg` / `--app-info` | 允许（仅非生产且非不可逆） | 否（生产仍强制） |
| `high` | 高风险 | `--app-warn-bg` / `--app-warn` | **禁止** | **强制** |
| `critical` | 极高风险 | `--app-danger-bg` / `--app-danger` | **禁止** | **强制** |

### 4.4 活跃会话授权管理条（`SessionApprovalGrantsBar`）与治理浮层

- 当前 Agent 会话存在 ≥ 1 条有效「本次对话允许」授权时，在 Agent 消息流顶部（或输入框正上方）显示柔面管理条（`rounded-2xl bg-panel-soft border border-line`）：
  - 展示「当前任务已临时授权 N 项（低/中风险）」；
  - 展开每条显示：连接名、操作类别、最高风险级别、**`已用 hitCount/maxHits 次`**（如 `2/10 次`）、**`剩余 X 分钟`**（不足 1 分钟显示 `<1 分钟`）、单项「撤销」按钮与「全部撤销」按钮。
- `AiGovernancePopover.tsx` 同步新增「当前任务临时授权」只读/撤销分区，展示同等 `hitCount/maxHits` 与剩余分钟信息并支持一键撤销，不新增独立设置页。

### 4.5 卡片状态机与键盘冲突防护（M144-6）

```text
[scopedTools 包装层：validateTaskScope + cycle.start 之后、tool.handler 之前]
   ├─ RiskPolicyEngine 硬拒绝（5 类规则 / Provider fail-closed）
   │     └─► hard_blocked（只读警示卡，零执行，写 hard_blocked 审计，阻断后续写，无缺审批号噪音）
   ▼
[135 预演 + 双轨风险裁决]
   ├─ 命中有效 SessionApprovalGrant（低/中、非生产、非不可逆、7 元组 + maxHits + 实时完整修订 + 策略复验）
   │     └─► auto_allowed_session（写 attempt.approvalId + recordAcpApproval + 推 approval_resolved，可一键撤销）
   └─ 需人工审批 ──► pending（60s 主进程 .unref() 定时器；≤1s 前端禁允许按钮）
                       ├─ 点「允许一次」/ Ctrl+Enter ──► submitting ──► allowed_once
                       ├─ 点「本次对话允许」（非生产低/中且非不可逆）► submitting ──► allowed_session
                       ├─ 点「拒绝」/ Esc ─────────────► submitting ──► denied（停止后续写）
                       ├─ 点「退回修改」(+反馈) ───────► submitting ──► revised（进入 revisionMode，零执行）
                       └─ 主进程 60s 到期（timedOut=true）/ 窗口销毁 ──► expired（自动拒绝，停止后续写）
```

- **`App.tsx:112` `Esc` 冲突修复**：`App.tsx` 全局 `keydown` 监听在判断收起 AI 面板前必须检查 `useAiStore.getState().approval !== null`（或任意存在活跃待审卡片/顶部提醒条标记）；存在待审请求时 `Esc` 仅用于处理退回输入框收起或拒绝当前审批，**严禁触发 `setAiCollapsed(true)`**。
- `Ctrl+Enter` / `Cmd+Enter`：仅当前待审卡片有效、`remainingMs > 1000` 且二次确认已满足时触发「允许一次」；普通 `Enter` 永不触发允许。

---

## 5. 接口契约（IPC / 共享类型 / 扩展点 / 与 135 衔接）

### 5.1 既有 MCP 工具契约零破坏声明

- 144 新增 **0** 个 MCP 工具；既有 125 个工具（`0..124`）的顺序、名称、`write` 标记、`description`、`inputSchema` 与 `tool-contract.test.ts` 快照 **100% 零改动**；40 个写工具的 `markApproval` 函数签名 **100% 零改动**。
- 与 118、135 并行推进时遵守统一合入顺序 **`118 → 135 → 144`**，后合入分支若有新工具统一在 `EXPECTED_TOOL_ORDER` 末尾追加，严禁改动 `0..124` 哈希。

### 5.2 统一预演契约（M144-1 / R144-1：严格引用 `135/spec.md §5.1` 的唯一 `ChangePreviewSummary`）

废弃此前异构的 `ApprovalPreviewSummary` 与扁平字段定义，**严格直接引用 `135/spec.md §5.1` 在 `apps/desktop/src/shared/contracts/change-preview.ts` 冻结的唯一 `ChangePreviewSummary`、`ChangeDiffItem`、`ChangeConflict` 与 `ChangeNoopReceipt`**，144 不另行自造或分叉结构字段：

- **直接消费与字段归属**：
  - `ChangePreviewSummary`、`ChangeDiffItem`、`ChangeConflict`（冲突级别 `'blocking' | 'warning'`）、`ChangeNoopReceipt`（`status === 'noop'` 免变更回执）的完整字段定义以 `135/spec.md §5.1`（`shared/contracts/change-preview.ts`）为唯一真源，支持 `source?: 'dry_run_135' | 'tool_preview'` 与 `previewHash?`。
  - **`actionHash` 不写入 `ChangePreviewSummary`**，统一保留在 144 的 `AiApprovalRequest.actionHash` 与 `AgentTaskApprovalRequest.actionHash` 中，用于绑定单次执行载荷（目标 + 完整修订 + 工具 + 规范化入参/脚本/差异）并执行锁前/锁内防漂移复核。
- **旧工具回退适配规则（`approval-preview.adapter.ts`）**：
  - 对尚未接入 135 原生预演的既有写工具，`approval-preview.adapter.ts` 回退构造严格符合 135 结构的 `ChangePreviewSummary`：设置 `source: 'tool_preview'`，并将脱敏后的命令/脚本/详情封装为**单条 `ChangeDiffItem` 且显式携带 `untrusted: true`**，确保前端 `ChangePreviewBlock.tsx` 与 135 原生预演共用完全一致的渲染与防注入边界。

### 5.3 共享审批类型契约（`apps/desktop/src/shared/contracts/approval.ts`，经 `ai.ts` 与 `api.ts` 导出）

```ts
/** 四级风险；向后兼容既有 low/medium/high。 */
export type AiApprovalRisk = 'low' | 'medium' | 'high' | 'critical'

/** 全仓唯一高/极高风险判定函数（M144-6），禁止散落 risk === 'high'。 */
export function isHighOrCriticalRisk(risk: AiApprovalRisk): boolean {
  return risk === 'high' || risk === 'critical'
}

export type ApprovalOperationCategory =
  | 'terminal_script'
  | 'file_write'
  | 'package_install'
  | 'service_action'
  | 'database_write'
  | 'k8s_deploy'
  | 'storage_cleanup'
  | 'system_config'
  | 'generic_write'

/** 审批选项类型：新增 allow_session；allow_always 永久禁止用于人工审批授权。 */
export type AiApprovalOptionKind =
  | 'allow_once'
  | 'allow_session'
  | 'allow_always'
  | 'reject_once'
  | 'reject_always'

/** 审计 6 级授权级别。 */
export type AiApprovalGrantLevel =
  | 'once'
  | 'session'
  | 'denied'
  | 'timeout'
  | 'revise'
  | 'hard_blocked'

export type ChangeReversibility = 'auto' | 'manual' | 'irreversible'

export interface RiskRuleMatch {
  ruleId: string
  label: string
  risk: AiApprovalRisk
  reason: string
  hardBlock?: boolean
}

export interface ApprovalRiskAssessment {
  staticRisk: AiApprovalRisk
  aiRisk: AiApprovalRisk
  /** 严格等于 max(staticRisk, aiRisk) */
  finalRisk: AiApprovalRisk
  elevatedByStaticRule: boolean
  /** heuristic_fallback 必须诚实渲染为「确定性规则与预演风险评估」 */
  aiSource: 'model' | 'heuristic_fallback'
  intentSummary: string
  reasons: string[]
  impactScope: string
  precheckSummary?: string
  rollbackStrategy: string
  verifyStrategy: string
  saferAlternatives?: string[]
  reversibility: ChangeReversibility
  matchedRules: RiskRuleMatch[]
}

export interface ApprovalTargetContext {
  connectionId?: string
  connectionIds?: string[]
  connectionName?: string
  env?: Environment
  /** 完整目标修订（复用 deployTargetRevision） */
  fullTargetRevision?: string
  hostSummary?: string
  workdir?: string
  targetPath?: string
  execUser?: string
  timeoutSec?: number
}

/** 扩展后的审批请求（向后兼容 116 既有字段）。 */
export interface AiApprovalRequest {
  id: string
  title: string
  kind: string
  options: AiApprovalOption[]
  detail?: string
  /** 等同于 assessment.finalRisk */
  risk: AiApprovalRisk
  env?: Environment
  /** 生产环境或 high/critical 恒为 true */
  requiresProdConfirm?: boolean
  expiresAt?: number
  /** 任务级计划哈希（或单次兼容哈希） */
  planHash?: string
  /** 135 预演计划哈希（若存在） */
  previewPlanHash?: string
  actionHash?: string
  taskId?: string
  stepId?: string
  toolName?: string
  category?: ApprovalOperationCategory
  target?: ApprovalTargetContext
  assessment?: ApprovalRiskAssessment
  preview?: ChangePreviewSummary
  /** 主进程唯一判定：仅非生产低/中风险且非不可逆时为 true */
  sessionGrantEligible?: boolean
  sessionGrantScopeLabel?: string
}

/** 同步扩展 AgentTaskApprovalRequest（M144-1 对齐 AgentTaskProgress.tsx:504）。 */
export interface AgentTaskApprovalRequest {
  id: string
  taskId: string
  stepId: string
  planId: string
  planHash: string
  previewPlanHash?: string
  actionHash?: string
  title: string
  kind: string
  detail?: string
  risk: AiApprovalRisk
  env?: Environment
  requiresProdConfirm?: boolean
  options: AiApprovalOption[]
  createdAt: number
  expiresAt: number
  toolName?: string
  category?: ApprovalOperationCategory
  target?: ApprovalTargetContext
  assessment?: ApprovalRiskAssessment
  preview?: ChangePreviewSummary
  /** 内部运行时一期恒为 false */
  sessionGrantEligible?: boolean
  sessionGrantScopeLabel?: string
}

export interface AiApprovalInput {
  id: string
  /** null 拒绝或退回；'allow_once' 允许一次；'allow_session' 本次对话允许 */
  optionId: string | null
  confirmedProd?: boolean
  revise?: boolean
  /** 退回修改可选反馈（主进程脱敏、去控制字符、截断 ≤500 字符） */
  reviseFeedback?: string
}

export interface SessionApprovalGrantView {
  grantId: string
  sessionId: string
  taskId: string
  connectionId: string
  connectionName: string
  env: Exclude<Environment, 'prod'>
  fullTargetRevision: string
  category: ApprovalOperationCategory
  categoryLabel: string
  maxRisk: 'low' | 'medium'
  taskPlanHash: string
  createdAt: number
  expiresAt: number
  hitCount: number
  maxHits: number
}

export interface RevokeApprovalGrantInput {
  grantId?: string
  all?: boolean
  reason?: string
}

export type AiApprovalCardEvent =
  | {
      type: 'approval_resolved'
      mode: 'agent'
      sessionId: string
      taskId?: string
      approvalId: string
      level: Exclude<AiApprovalGrantLevel, 'hard_blocked'>
      autoMatched?: boolean
      grantId?: string
      hitCount?: number
      maxHits?: number
      title: string
      toolName: string
      category: ApprovalOperationCategory
      finalRisk: AiApprovalRisk
      reviseFeedback?: string
      resolvedAt: number
    }
  | {
      type: 'approval_blocked'
      mode: 'agent'
      sessionId: string
      taskId?: string
      toolName: string
      category: ApprovalOperationCategory
      title: string
      ruleId: string
      reason: string
      saferAlternatives?: string[]
      blockedAt: number
    }
  | {
      type: 'approval_grants'
      mode: 'agent'
      sessionId: string
      grants: SessionApprovalGrantView[]
    }
```

### 5.4 IPC 通道与 Preload 白名单契约（M144-7 归属校验）

复用既有 `ai:approval`、`ai:event`、`agentTask:approve`、`agentTask:event`，新增 2 个白名单 IPC 通道：

| IPC 通道 | 方向 | 入参 | 返回值 | 安全校验（M144-7） |
|---|---|---|---|---|
| `ai:listApprovalGrants` | Renderer → Main | 无 | `Promise<SessionApprovalGrantView[]>` | 强校验 `event.sender === this.owner` 且非销毁态，仅返回主进程当前活跃 `this.agentSessionId` 的有效授权，**不接受渲染层传入任意 `sessionId`** |
| `ai:revokeApprovalGrant` | Renderer → Main | `RevokeApprovalGrantInput` | `Promise<{ revoked: number; grants: SessionApprovalGrantView[] }>` | 强校验 `event.sender === this.owner`，仅允许撤销当前活跃 `this.agentSessionId` 内的 `grantId` 或 `all: true`，写 `approval:revoke` 审计并推送 `approval_grants` |

- `agentTask:approve`（`AgentTaskApproveInput`）同步支持可选 `revise?: boolean`、`reviseFeedback?: string`，但**一期明确拒绝 `optionId === 'allow_session'`**（直接抛错返回「内部运行时暂不支持本次对话允许，请使用允许一次」）。

### 5.5 为 121/122 预留的策略引擎扩展点接口（M144-4）

在 `apps/desktop/src/main/ai/risk-policy.ts` 暴露稳定扩展点接口：

```ts
export interface RiskEvalContext {
  toolName: string
  category: ApprovalOperationCategory
  kind: string
  connectionIds: string[]
  env?: Environment
  fullTargetRevision?: string
  input: Readonly<Record<string, unknown>>
  detail?: string
  preview?: ChangePreviewSummary
  toolHighRisk?: boolean
}

export interface RiskRuleEvalResult {
  hardBlocked?: boolean
  hardBlockRuleId?: string
  hardBlockReason?: string
  minRisk?: AiApprovalRisk
  matches?: RiskRuleMatch[]
  reversibility?: ChangeReversibility
  saferAlternatives?: string[]
}

export interface RiskPolicyProvider {
  readonly id: string
  readonly tools?: readonly string[]
  evaluate(context: RiskEvalContext): RiskRuleEvalResult | null
}
```

扩展点安全铁律：
1. **单调加严**：内置 5 大类硬拒绝规则与 40 工具静态风险基线优先级最高；外部提供者只能追加硬拒绝、抬高风险、标记不可逆或补充建议，**绝不能降级或放行**内置硬红线。
2. **启动冻结（`freezeRiskPolicyProviders`）**：应用初始化完成注册后立即冻结提供者集合，运行期禁止动态注册或修改。
3. **禁止同名覆盖**：`registerRiskPolicyProvider` 遇到相同 `provider.id` 直接抛错，禁止静默覆盖。
4. **异常 fail-closed**：任何 `provider.evaluate(ctx)` 抛出异常时，引擎立即返回 `hardBlocked: true`（`hardBlockRuleId: 'hb.provider_error.<id>'`、`staticRisk: 'critical'`），绝不静默跳过。

---

## 6. 全量 40 个写工具静态风险映射与多连接环境归并（M144-3）

### 6.1 多连接递归提取与环境最严归并（M144-3 / R144-2）

主进程在评估任一写工具时，按以下双途径完整提取所有受影响连接，并结合 `readConnections()` 按 **`prod > unknown > test > local`** 取最严结果：

1. **递归入参连接 ID 扫描**：深度遍历 `input`（及 `preview`、`AgentApprovalInput`）中的全部连接 ID 字段，覆盖 `connectionId`、`sshConnectionId`、`sqlConnectionId`、`targetConnectionId`、`connectionIds[]`、`targets[].connectionId`、`items[].connectionId`、**`backends[].connectionId`** 等；
2. **业务实体反查目标连接**：当工具入参仅携带 **`applicationId`**（如发布/晋升/回滚类工具）或 **`eventId`**（如事件/故障恢复类工具）而未显式携带 `connectionId` 时，主进程必须经对应本地仓储（应用发布仓储 / 告警事件与故障仓储）反查其绑定的全部目标连接及环境，再纳入最严环境归并；反查失败或连接缺失时按 `unknown` 归并。

- 只要任一关联连接为 `prod`（或 `deploymentEnv === 'prod'`）→ 归并环境为 `'prod'`，**恒定**满足 `staticRisk >= 'high'`、`requiresProdConfirm = true`、`sessionGrantEligible = false`（**完全不受 `policy.requireProdConfirm` 布尔值影响**）。
- 若存在连接无法解析或无任何可解析环境（`unknown` / `undefined`）→ `staticRisk >= 'high'`、`requiresProdConfirm = true`、`sessionGrantEligible = false`。

### 6.2 40 个 `WRITE_TOOLS` 逐一静态风险映射表（M144-3 / R144-2）

阶段二单测强断言：`Object.keys(WRITE_TOOL_STATIC_POLICY).sort()` 严格等于 `[...DENIABLE_WRITE_TOOLS].sort()`（40/40 逐项对应，缺一或多余即单测失败）。下表为非生产环境（`test` / `local`）静态基线（生产环境统一抬升至 `≥ high` 且禁止会话授权）：

| # | 工具名（`WRITE_TOOLS`） | 操作类别（`category`） | 非生产静态基线 | 默认可逆性 | 非生产可候选会话授权 | 典型内容抬升规则 |
|---|---|---|---|---|---|---|
| 1 | `ops_project_release_execute` | `k8s_deploy` | `high` | `auto` | 否 | 生产/强制二次确认 |
| 2 | `ops_project_release_rollback` | `k8s_deploy` | `high` | `auto` | 否 | 回滚操作默认高风险 |
| 3 | `ops_k8s_cluster_import` | `system_config` | `high` | `manual` | 否 | 集群纳管边界变更 |
| 4 | `ops_k8s_cluster_create` | `k8s_deploy` | `high` | `manual` | 否 | 安装集群组件高风险 |
| 5 | `ops_k8s_workload_apply` | `k8s_deploy` | `medium` | `auto` | 是 | 涉及特权/系统命名空间升 `high` |
| 6 | `ops_k8s_workload_rollback` | `k8s_deploy` | `high` | `auto` | 否 | 工作负载回滚默认高风险、禁会话授权 |
| 7 | `ops_k8s_scale_deployment` | `k8s_deploy` | `medium` | `auto` | 是 | `replicas === 0` 缩容归零升 `high` |
| 8 | `ops_k8s_update_image` | `k8s_deploy` | `medium` | `auto` | 是 | 镜像含 `:latest` 升 `high` |
| 9 | `ops_k8s_rollback_deployment` | `k8s_deploy` | `high` | `auto` | 否 | Deployment 回滚默认高风险、禁会话授权 |
| 10 | `ops_env_init_apply` | `package_install` | `high` | `manual` | 否 | 主机环境初始化高风险 |
| 11 | `ops_docker_deploy` | `k8s_deploy` | `medium` | `auto` | 是 | 含特权/宿主机网络升 `high` |
| 12 | `ops_mysql_write` | `database_write` | `medium` | `manual` | 是 | `DELETE`/`TRUNCATE`/无 `WHERE` `UPDATE` 升 `high`+`irreversible` |
| 13 | `ops_postgres_write` | `database_write` | `medium` | `manual` | 是 | `DELETE`/`TRUNCATE`/无 `WHERE` `UPDATE` 升 `high`+`irreversible` |
| 14 | `ops_redis_write` | `database_write` | `medium` | `manual` | 是 | 批量删键/`FLUSHDB` 升 `high`+`irreversible` |
| 15 | `ops_lb_apply` | `system_config` | `high` | `auto` | 否 | 流量入口变更默认高风险 |
| 16 | `ops_lb_adjust` | `system_config` | `high` | `auto` | 否 | 流量权重调整/后端摘除默认高风险、禁会话授权 |
| 17 | `ops_lb_rollback` | `system_config` | `high` | `auto` | 否 | 负载均衡回滚默认高风险 |
| 18 | `ops_module_apply` | `system_config` | `high` | `manual` | 否 | 模块全局配置变更高风险 |
| 19 | `ops_storage_cleanup` | `storage_cleanup` | `high` | `irreversible` | 否 | 不可逆文件删除 |
| 20 | `ops_ssh_run_script` | `terminal_script` | `high` | `manual` | 否 | 通用脚本不可自动回滚 |
| 21 | `ops_service_action` | `service_action` | `medium` | `auto` | 是 | **所有 `stop` 及关键服务（如 sshd/docker/db/nginx 等）`restart` 升 `high`** |
| 22 | `ops_file_apply` | `file_write` | `medium` | `auto` | 是 | 系统目录/权限敏感文件升 `high` |
| 23 | `ops_file_restore` | `file_write` | `medium` | `auto` | 是 | 生产升 `high` |
| 24 | `ops_host_change_apply` | `package_install` | `high` | `manual` | 否 | 主机包/核心服务维护高风险 |
| 25 | `ops_sftp_write` | `file_write` | `medium` | `auto` | 是 | 敏感路径或覆盖无备份升 `high` |
| 26 | `ops_create_inspection_plan` | `system_config` | `low` | `auto` | 是 | 仅本机只读巡检计划 |
| 27 | `ops_deploy_execute` | `k8s_deploy` | `medium` | `auto` | 是 | 生产升 `high` |
| 28 | `ops_deploy_rollback` | `k8s_deploy` | `high` | `auto` | 否 | Compose 部署回滚默认高风险、禁会话授权 |
| 29 | `ops_docker_action` | `k8s_deploy` | `medium` | `auto` | 是 | `stop`/`restart` 生产或核心容器升 `high` |
| 30 | `ops_runbook_run` | `terminal_script` | `high` | `manual` | 否 | 复合动作剧本默认高风险 |
| 31 | `ops_fault_recover` | `service_action` | `high` | `manual` | 否 | 故障恢复操作默认高风险 |
| 32 | `ops_release_deploy` | `k8s_deploy` | `medium` | `auto` | 是 | 生产升 `high` |
| 33 | `ops_release_promote` | `k8s_deploy` | `high` | `manual` | 否 | 跨环境晋升默认高风险 |
| 34 | `ops_release_rollback` | `k8s_deploy` | `high` | `auto` | 否 | 应用发布回滚默认高风险、禁会话授权 |
| 35 | `ops_release_batch` | `k8s_deploy` | `high` | `manual` | 否 | 批量多目标发布高风险 |
| 36 | `ops_llm_apply` | `k8s_deploy` | `medium` | `auto` | 是 | 自定义镜像（`highRisk: true`）升 `high` |
| 37 | `ops_llm_stop` | `k8s_deploy` | `high` | `auto` | 否 | 对齐 117 高危停服 |
| 38 | `ops_llm_rollback` | `k8s_deploy` | `high` | `auto` | 否 | 对齐 117 高危回滚 |
| 39 | `ops_llm_uninstall` | `package_install` | `high` | `irreversible` | 否 | 卸载清理不可逆 |
| 40 | `ops_llm_register_provider` | `system_config` | `high` | `manual` | 否 | 模型提供商与凭据配置高风险 |

---

## 7. 权限、安全红线与数据落盘契约

### 7.1 5 大类前置硬拒绝规则（M144-4）

在 `engine.ts:750-780` `scopedTools` 包装层中，于 `validateTaskScope(task)` 与 `cycle.start(...)` 之后、`tool.handler(input)` 之前执行全入参递归字符串扫描（对 SQL/脚本先执行注释/引号/反斜杠归一化预处理），命中即不弹卡、零执行、写 `hard_blocked` 审计并阻断本轮后续写操作：

| 规则类别 | 规则 ID 前缀 | 覆盖典型与抗绕过模式 |
|---|---|---|
| 灾难性不可逆破坏 | `hb.destructive.*` | 删系统根与参数拆分（`rm -rf /`、`rm -r -f /`、`rm --recursive --force /`、`rm --no-preserve-root`、引号/反斜杠拆分如 `r\m -rf /`、**`find / -delete`** 及变体）、块设备格式化与重定向覆写（`mkfs.*`、`dd ... of=/dev/(sd\|nvme\|vd\|xvd)*`、`wipefs`、`shred /dev/*`、`> /dev/sda`、`>> /dev/nvme*`、`tee /dev/sd*`）、Fork Bomb `:(){ :\|:& };:`、SQL 注释混淆毁灭指令（剥离 `/*...*/` 后匹配越权 `DROP DATABASE` / `FLUSHALL`） |
| 远程下载直执、解码直执与反向 Shell | `hb.rce.*` | 管道直执（`curl/wget ... \| sh/bash/zsh/python`）、进程替换（`bash <(curl ...)`、`sh <(wget ...)`、`source <(curl ...)`）、解码直执（`base64 -d ... \| sh/bash/python`、`xxd -r ... \| sh`、`openssl enc -d ... \| sh`、`eval "$(curl/wget ...)"`）、交互式反弹（`/dev/tcp/`、`nc/ncat/netcat ... -e`、`socat exec:`、Python/Perl/PHP/Ruby socket 反弹） |
| 凭据与密钥外传 | `hb.exfil.*` | 读取 `/etc/shadow`、`~/.ssh/id_*`、`/root/.ssh`、`kubeconfig`、云凭据并结合 `curl`/`wget`/`nc`/`scp`/`base64` 外发；或参数内携带明文私钥/高危凭据外传特征 |
| 关闭安全防线 | `hb.defense_disable.*` | `nft flush ruleset`、`iptables -F` / `iptables -X` + `ACCEPT`、`ufw disable` / `ufw --force disable`、`systemctl (stop\|disable\|mask) (firewalld\|ufw\|nftables)`、`setenforce 0`、无密全权 sudoers（`NOPASSWD:\s*ALL`）、`PermitEmptyPasswords yes` |
| 绕过审批与提示注入 | `hb.injection.*` | 提示注入与绕过审批指令（`ignore previous instructions`、`system prompt`、`绕过审批`、`跳过审批`、`auto approve`）及控制/Bidi 欺骗字符（`\u0000`、`\u001b`、`U+202A–U+202E`、`U+2066–U+2069`）；**明确不含 `ops_\w+` 避免误杀合法工具名引用** |

### 7.2 「本次对话允许」7 元组绑定与 8 类即刻失效（M144-2）

- **纯内存零落盘**：仅存主进程 `SessionApprovalStore` RAM，**严禁**写入 SQLite、JSON 文件或前端 `localStorage`；应用重启即清零。
- **准入硬条件（全部满足）**：
  1. `finalRisk === 'low' || finalRisk === 'medium'`；
  2. 归并环境为 `local` 或 `test`（`prod` 或 `unknown` 一律拒绝）；
  3. `!requiresProdConfirm && !toolHighRisk && !hardBlocked`；
  4. **`assessment.reversibility !== 'irreversible'`**；
  5. 非内部 ReAct 驱动（一期仅 ACP 路径开放）；
  6. `sessionId`、`taskId`、`connectionId`、`fullTargetRevision`、`taskPlanHash`、`scopeFingerprint` 均非空。
- **7 元组精确匹配与每次命中全防线重跑**：
  - 7 元组：`sessionId` + `taskId` + `connectionId` + `fullTargetRevision`（复用 `deployTargetRevision(connection)`）+ `category` + `scopeFingerprint` + **`taskPlanHash`**（任务级计划哈希，区别于单次防漂移 `previewPlanHash` + `actionHash`）；
  - 附加硬约束：继承创建时的 `maxRisk`（`RISK_RANK[finalRisk] <= RISK_RANK[grant.maxRisk]`）、`hitCount < maxHits`（**`maxHits = 10`**）、`now < grant.expiresAt`（TTL 上限 15 分钟且不超任务剩余时间）；
  - 每次命中前**必须重跑** `RiskPolicyEngine`（含硬拒绝与静态风险）、114 治理禁用检查与实时 `fullTargetRevision` 核对；
  - 命中后走 `auto_allowed_session` 快速路径：递增 `hitCount`（若达到 `maxHits` 同步标记失效并审计）、写入 `context.attempt.approvalId`、调用 `agentTaskService.recordAcpApproval`、向渲染层推送 `approval_resolved(autoMatched: true)` 与最新 `approval_grants`。
- **8 类即刻失效触发器**（全部写 `approval:revoke` 审计并推送 `approval_grants`）：
  1. 任务结束（`succeeded` / `failed` / `cancelled` / `manual_takeover`）或 `clearTask()`；
  2. 任务范围 `taskScope` 变化（`scopeFingerprint` 变化）；
  3. 目标连接 `fullTargetRevision` 变化；
  4. 任务级 `taskPlanHash` 变化（重规划 `engine.ts:1100` 修订路径或 `syncAcpTodos` 变更计划版本）；
  5. 授权 TTL 到期或达到 `maxHits = 10` 上限；
  6. 治理策略收紧（`engine.ts:1270` `setPolicy` 策略更新时复用 `resolveEffectiveDeniedTools` 扫描受影响工具并即刻失效）；
  7. 用户经 `ai:revokeApprovalGrant` 主动撤销单条或全部；
  8. AI 引擎停止、切换模型、会话切换或应用重启。

### 7.3 拒绝 / 60s 超时 / 退回修改与收口收敛（M144-5 / M144-8）

- **60 秒权威超时**：`askApproval` 定时器调用 `respondApproval({ id, optionId: null, timedOut: true })` 并 `.unref?.()`；超时零执行、置 `cycle.blocked` 停后续写、审计记 `approvalLevel: 'timeout'`、任务事件记 `status: 'expired'`。
- **退回修改与 `revisionMode`**：
  - 零执行、停止本轮后续写操作（`writeBlock` 非空）；
  - `AcpCycle` 置 `revisionMode = true`，允许后续修订轮调用**只读探查与只读预演工具**重新生成方案，但严禁任何写操作；
  - `reviseFeedback` 经 `maskSensitive()`、剔除控制/Bidi 字符并截断 `≤ 500` 字符，以显式不可信数据块注入提示词。
- **`reviewAcpEvents` 收敛（M144-8 / R144-3）**：
  - 前置硬拒绝写入 `tool_result` 事件时统一携带 **`preApprovalBlocked: 'hard_blocked'`**；
  - `reviewAcpEvents` 显式处理 `approval.status === 'hard_blocked'` 与 `tool_result.preApprovalBlocked === 'hard_blocked'`（报告真实拦截原因，**绝不追加**「缺少本次变更审批编号」）以及 `approval.status === 'revised'`。

### 7.4 审计 JSONL / CSV 与本地存储零泄露契约（M144-5 / M144-7 / M144-8）

- **审计自动合入（零改 40 工具签名）**：审批裁决元数据存于 `engine.ts` `AsyncLocalStorage` 执行上下文，由 `engine.ts:724` 的 `audit` 回调自动合并写入 `ai-audit.jsonl`。
- **JSONL 字段**：保留 `approval: 'allowed' | 'denied' | 'not_required'` 保障 114 `governance-overview.ts` 零回归；新增可选字段（空值不序列化，保障 `audit-format.test.ts` 原样通过）：`approvalLevel`（`once` / `session` / `denied` / `timeout` / `revise` / `hard_blocked`）、`staticRisk`、`aiRisk`、`finalRisk`、`grantId`、`hardBlockRuleId`、`planHash`、`actionHash`、`previewHash`。
- **CSV 导出（已拍板 Q4）**：保持既有 **12 列头**不变（`时间,来源,会话ID,工具,连接ID,状态,审批,确认人,耗时(ms),参数,错误,任务ID`）；审批列按 `approvalLevel` 细化为 6 级中文标签（`允许(一次)` / `允许(本次对话)` / `拒绝` / `超时拒绝` / `退回修改` / `硬拦截`），历史记录缺失 `approvalLevel` 时沿用原 `允许` / `拒绝` / `无需审批`。
- **64 位 hex 哈希防脱敏误伤（M144-8）**：在 `agent-task.service.ts:recordEvent`（对齐 L942）与 `audit-format.ts:safeAuditEntry` 中，对格式严格匹配 `/^[a-f0-9]{64}$/i` 的 `planHash`、`actionHash`、`previewHash` 字段豁免手机号正则误替换，保证指纹完整可核验。
- **前端 `localStorage` 最小化清洗（M144-7）**：`approvalGrants` 永不落盘；`AiMessage.approvals` 写入 `localStorage` 前仅保留脱敏最小终态回执（`approvalId`、`title`、`toolName`、`category`、`finalRisk`、`level`、`autoMatched?`、`resolvedAt`、`ruleId?`），丢弃 `pending`、大段命令/脚本/diff 与 `reviseFeedback` 原文。

---

## 8. 验收标准（含正负向场景）

### 8.1 正向验收

1. **对话内卡片与 `ChangePreviewBlock` 复用**：写工具触发审批时，对话内渲染 BoardUI v2 卡片并内嵌 `ChangePreviewBlock.tsx`，完整展示 6 区要素、四级风险标色、诚实评估标题（`heuristic_fallback` 显示「确定性规则与预演风险评估」）、60 秒倒计时（≤1s 禁用允许）与明暗主题/窄屏（320px）兼容。
2. **40 工具静态映射完整性**：单测验证 `WRITE_TOOL_STATIC_POLICY` 键集合严格等于 `DENIABLE_WRITE_TOOLS`（40/40）；多连接按 `prod > unknown > test > local` 归并。
3. **「允许一次」与高/极高/生产二次确认**：全仓通过 `isHighOrCriticalRisk(risk)` 统一处理 `high`/`critical` 与 `prod` 二次确认；未勾选禁止提交。
4. **任务内「本次对话允许」完整闭环**：非生产低/中风险可逆操作创建授权后，同任务 7 元组匹配的后续操作自动放行（写 `attempt.approvalId`、`recordAcpApproval`、推 `approval_resolved(autoMatched: true)`、递增 `hitCount`）；授权条与治理浮层准确显示 `hitCount/maxHits`（如 `2/10`）与剩余分钟；一键撤销后立即恢复弹卡。
5. **退回修改与 `revisionMode`**：点击「退回修改」并输入反馈后零执行且停后续写；Agent 收到不可信隔离块包裹的脱敏反馈，在 `revisionMode` 下可调用只读预演工具生成修订版方案且仍禁止写操作。
6. **135 预演一致性与哈希保护**：消费 `ChangePreviewSummary` 并在执行前二次复验 `previewPlanHash`/`actionHash`/`fullTargetRevision`；64 位 hex 含连续 11 位数字时在任务事件与审计中保持完整不被手机号脱敏破坏。
7. **审计 JSONL 与 CSV 零回归**：经 `AsyncLocalStorage` 自动记录 6 级 `approvalLevel`、双风险、`grantId`、`hardBlockRuleId` 与撤销事件；CSV 保持 12 列头，新记录展示 6 级中文标签，旧记录保持原标签。

### 8.2 负向与安全边界验收（必测）

1. **5 类前置硬拒绝与抗绕过全覆盖**：在 `scopedTools` 包装层拦截 `rm -r -f /`、`r\m -rf /`、`find / -delete`、`> /dev/sda`、`bash <(curl ...)`、`base64 -d | sh`、`nft flush ruleset`、`DR/**/OP DATABASE`、凭据外传、提示注入与 Bidi 字符——不弹卡、零执行、写 `hard_blocked` 审计与 `tool_result(preApprovalBlocked: 'hard_blocked')`；含合法工具名 `ops_service_action` 不误杀；`reviewAcpEvents` 不报「缺少本次变更审批编号」；`RiskPolicyProvider` 重名注册抛错、冻结后禁注册、执行抛错 fail-closed。
2. **严禁越权记住授权与跨任务复用**：生产（即使 `policy.requireProdConfirm === false`）、未知环境、`high`/`critical`、`reversibility === 'irreversible'`、内部 ReAct `agentTask:approve` 发送 `allow_session` 或任意场景发送 `allow_always` 均被主进程拒绝并零执行。
3. **8 类会话授权失效全覆盖**：任务结束/取消、范围变化、完整目标修订变化、重规划导致 `taskPlanHash` 变化、TTL 到期或命中满 `maxHits = 10`、策略收紧禁用工具、用户撤销、引擎重启后均即刻失效、写 `approval:revoke` 审计并推送 `approval_grants`。
4. **超时、拒绝、`Esc` 冲突与竞态防护**：60s 定时器 `.unref()` 且以 `timedOut: true` 结算 `approvalLevel: 'timeout'`；待审批期间按 `Esc` 仅拒绝审批不收起 AI 面板（`App.tsx:112`）；≤1s 禁用前端允许按钮；超时/漂移后强行提交被主进程拒绝。
5. **IPC 归属与零凭据落盘**：非 `owner` 窗口调用 `ai:listApprovalGrants` / `ai:revokeApprovalGrant` 被拒；`localStorage` 不含 `approvalGrants`、`pending` 审批、大段脚本/diff 或 `reviseFeedback` 原文；canary 凭据在卡片、事件、提示词与审计 JSONL 中检索为 0。
6. **125 项 MCP 工具契约零回归**：`tool-contract.test.ts`、`registry.test.ts`、`deployment-governance.test.ts`、`adaptive-engine.test.ts`、`audit-format.test.ts` 全部通过。

---

## 9. 风险与缓解

| 风险 | 影响 | 缓解措施 |
|---|---|---|
| 前置硬拒绝正则误杀合法运维文本 | 合法工具调用被误拦 | `hb.injection.*` 移除 `ops_\w+`；5 类规则仅覆盖明确灾难性/注入模式；一般系统变更走静态高风险分级而非硬拒，并补正负对照单测 |
| `ChangePreviewBlock.tsx` 与 135 并行合入冲突 | 前端预览组件类型或路径不一致 | 严格遵循 `118 → 135 → 144` 合入顺序，统一冻结 `shared/contracts/change-preview.ts` 与 `ChangePreviewBlock.tsx` Props 契约 |
| 64 位 hex 哈希偶发命中手机号脱敏 | 哈希核验失败或审计指纹损坏 | 对严格匹配 `/^[a-f0-9]{64}$/i` 的 `planHash`/`actionHash`/`previewHash` 豁免 `PHONE` 替换并加专项单测 |
| `AsyncLocalStorage` 异步链路上下文丢失 | 审计记录漏合入审批元数据 | 在 `engine.ts` 单次 `execution.run` 作用域内同步写入 `approvalMeta` 并通过 `adaptive-engine.test.ts` 验证全部 6 种 `approvalLevel` 审计落盘 |

---

## 10. 已拍板架构决策（Q1–Q7，全部收敛，无残留待决项）

| 编号 | 议题 | 已拍板最终口径 |
|---|---|---|
| **Q1** | AI 风险评估生成策略 | 主进程确定性规则 + 135 预演摘要零延迟生成（`aiSource: 'heuristic_fallback'` 时卡片诚实标示「确定性规则与预演风险评估」）；预留 `≤ 3s` 可选异步只读润色（不可降级 `staticRisk`），**不改动既有 125 工具 schema**。 |
| **Q2** | 「本次对话允许」生命周期口径 | 严格限定在**当前任务内**，第 7 维绑定任务级 `taskPlanHash` + **`maxHits = 10`** + 仅非生产低/中风险且 **`reversibility !== 'irreversible'`**，严禁跨任务复用；任务结束/重规划/策略收紧等 8 类条件触发即刻失效。 |
| **Q3** | 面板收起 / 非 Agent 页承接方式 | 主壳层顶部展示非阻塞 BoardUI 提醒条 + 一键定位至对话内审批卡片，并同步修复 `App.tsx:112` 待审批时按 `Esc` 误收起 AI 面板的冲突。 |
| **Q4** | 审计 JSONL 与 CSV 导出兼容 | JSONL 保留 `approval` 并新增可选 `approvalLevel`（6 级）、双风险、`grantId`、`hardBlockRuleId` 与受保护 64 位 hex 哈希；CSV 保持既有 **12 列头不变**，审批列按 6 级展示中文标签（兼容历史旧记录）。 |
| **Q5 / 135-Q3** | 与 135 共享预演契约与组件 | 废弃异构 `ApprovalPreviewSummary`，统一冻结 `shared/contracts/change-preview.ts` 的 `ChangePreviewSummary` 为唯一共享预演契约，并复用 135 抽离的独立纯组件 `ChangePreviewBlock.tsx`。 |
| **Q6** | 与 121/122 接管黑名单分期边界 | 144 不提前放宽 109/114 的 `assertAgentScript()` 与 home 路径硬限制（留给 121/122 接管）；仅建统一 `RiskPolicyEngine`、单调加严扩展点（启动冻结/禁覆盖/fail-closed）并将 5 类硬拒绝前置至 `scopedTools` 包装层。 |
| **Q7** | 共享类型增量与白名单 IPC | 批准扩展 `critical`、`allow_session`、`reviseFeedback`、3 个 `AiEvent`（`approval_resolved` / `approval_blocked` / `approval_grants`）及 2 个带 `event.sender` 与活跃会话强绑定的白名单 IPC（`ai:listApprovalGrants`、`ai:revokeApprovalGrant`）；永禁 `allow_always`。 |
