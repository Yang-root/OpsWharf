# 144 Agent 对话内风险审批卡片（144-agent-risk-approval-card）测试验收报告

2026-12-25 · 本地整合验收（基于主工作区 `develop@2b1f3a3`，含未提交的 144 改动）

- 分支/工作区：`Yang-root/144-agent-risk-approval-card` 的未提交实现已复制整合到主工作区 `G:/agent运维工具`（当前 `develop@2b1f3a3`，已包含 118 服务器状态监测与 135 变更预演/幂等）
- 说明：按开发规范**不 commit、不 push**；`git status` 中的 DSH profile 改动与 `docs/261224新功能开发计划.md` 为既有并行改动，未纳入本次功能实现
- 环境：Windows 11 · Node v24 · PowerShell 5
- 工作目录：`apps/desktop`

## 结论

**有条件通过。**

- 阶段二本地自动化与隔离桌面门禁全部通过：类型检查 0 错误；隔离构建成功；非集成全量单测 **222 文件 / 2,027 项通过，0 失败、0 跳过**；144 专项 5 个测试文件 **23/23 通过**；隔离 Electron 审批卡片冒烟与导航回归冒烟均通过。
- 条件：真实外部 LLM + 真实 SSH/K8s 主机上的端到端会话审批、退回修改二次规划以及可选异步风险润色（≤3s）体感尚未执行（当前以确定性规则 + Mock ACP/IPC 全链路覆盖），如实记为「待联调」，不计入通过。
- 未连接真实业务系统、未调用付费模型、未使用真实凭据；全部测试基于 Mock 目标与隔离环境。
- 合流顺序已满足 `118 → 135 → 144`：当前总 MCP 工具 **128**（144 新增 0 个工具）、写工具 **40**，既有模块 20 页 / 98 能力未变。

## 一、工程门禁（实跑）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck` | 通过，0 错误 |
| 隔离构建 | `npx electron-vite build --outDir "G:\\agent运维工具\\apps\\desktop\\node_modules\\.cache\\opswharf-144\\build"` | 退出码 0；`main/index.js` 2,451.69 kB、`preload/index.js` 20.41 kB、`renderer/index.html` 0.77 kB、CSS 198.96 kB、JS 5,128.95 kB；仅有既有 `INEFFECTIVE_DYNAMIC_IMPORT` 警告 |
| 非集成全量单测 | `npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3` | **222 passed（222 文件）；2,027 passed（2,027 测试）；0 failed；0 skipped**；耗时 147.07s |
| 144 专项单测 | 见下表 | **5 passed（5 文件）；23 passed（23 测试）；0 failed** |
| 隔离 Electron 冒烟（审批卡片） | `npx electron scripts/smoke-approval-card.cjs "G:\\agent运维工具\\apps\\desktop\\node_modules\\.cache\\opswharf-144\\build"` | 退出码 0；`PASS 144 smoke: approval card, ChangePreviewBlock, Esc no-collapse, session grants bar, hard_blocked, dark/narrow verified` |
| 隔离 Electron 冒烟（导航回归） | `npx electron scripts/smoke-navigation.cjs "G:\\agent运维工具\\apps\\desktop\\node_modules\\.cache\\opswharf-144\\build"` | 退出码 0；`PASS 083`、`PASS 084`、`PASS 085` 全部通过 |

### 144 专项单测明细

| 测试文件 | 通过数 | 关键覆盖 |
| --- | ---: | --- |
| `src/main/ai/risk-policy.test.ts` | 6/6 | 40/40 `DENIABLE_WRITE_TOOLS` 静态风险映射强断言；多连接与实体反查环境最严归并（prod/unknown/test/local）；5 类抗绕过硬拒绝（含 `find / -delete`、进程替换、解码直执、参数拆分、SQL 注释混淆等）；`ops_\w+` 不误杀；AI 不能降级静态风险；`RiskPolicyProvider` 冻结/同名覆盖拒绝/fail-closed |
| `src/main/ai/approval-preview.adapter.test.ts` | 3/3 | 135 `ChangePreviewSummary` 透传；`status === 'noop'` 处理；旧写工具回退适配 `ChangeDiffItem(untrusted: true)`；`blocking` 冲突阻断与预演哈希漂移拦截 |
| `src/main/ai/session-approval.store.test.ts` | 3/3 | 「本次对话允许」7 元组绑定；创建/命中/次数耗尽/撤销；生产、高/极高风险、未知环境、不可逆操作拒接；与 `resolveEffectiveDeniedTools` 联动失效及 8 类即刻失效 |
| `src/main/ai/approval-144-e2e.test.ts` | 5/5 | ACP 写工具全链路：前置硬拒绝（零执行、`hard_blocked`、不误报缺审批号）、135 预演与 `actionHash`/`previewPlanHash` 绑定、允许一次/本次对话允许自动放行、退回修改只读修订、60s 超时与漂移拒绝、审计与事件收口 |
| `src/renderer/src/components/ai/AgentApprovalCard.test.tsx` | 6/6 | 对话内卡片 6 区渲染与 135 `ChangePreviewBlock` 复用；诚实标题「确定性规则与预演风险评估」；≤1s 禁用允许按钮；`isHighOrCriticalRisk` 强确认；`Esc` 拒绝不收起 AI 面板；退回反馈；紧凑自动放行态、硬拦截卡无允许按钮；授权条 `hitCount/maxHits` 与剩余分钟；`localStorage` 清洗 |

## 二、契约与安全红线核对

| 核对项 | 证据 | 结果 |
| --- | --- | --- |
| 5 类前置硬拒绝 | `engine.ts` `scopedTools` 在 `tool.handler` 之前调用风险策略，命中后写 `tool_result(preApprovalBlocked: 'hard_blocked')`、推 `approval_blocked`、置 `cycle.blocked`；E2E 验证零执行、无允许按钮 | 通过 |
| 40 个写工具完整映射 | `risk-policy.test.ts` 断言映射键集合严格等于 `DENIABLE_WRITE_TOOLS`；治理清单 `WRITE_TOOLS` 保持 40 | 通过 |
| 生产/高风险零妥协 | `prod` 恒定 `staticRisk >= 'high'`、`requiresProdConfirm = true`、`sessionGrantEligible = false`；`high`/`critical` 与 `irreversible` 不可记住授权；内部 ReAct `allow_session` 与全局 `allow_always` 均被拒绝 | 通过 |
| 「本次对话允许」边界 | 7 元组含 `sessionId + taskId + connectionId + fullTargetRevision + category + scopeFingerprint + taskPlanHash`，`maxHits = 10`，纯内存不落盘，每次命中重跑策略/治理/完整修订；重规划、策略收紧、任务结束/取消、范围/修订变化、TTL/次数耗尽、撤销、重启即失效 | 通过 |
| 与 135 预演一致性 | 消费 `ChangePreviewSummary`；审批前生成 `actionHash`，锁前/锁内复验 `previewPlanHash`、`actionHash`、完整目标修订与 135 `verifyBeforeCommit`；漂移零执行 | 通过 |
| 退回修改与修订模式 | `AcpCycle.revisionMode` 允许只读预演/探查；`reviseFeedback` 脱敏截断并标不可信数据块；写操作仍禁止 | 通过 |
| 交互与持久化 | `App.tsx` 待审批按 `Esc` 只拒绝不收起；卡片/顶部提醒条/授权条与治理浮层展示次数和剩余时间；`approvalGrants` 不落 `localStorage`，消息审批记录持久化前只保留脱敏终态 | 通过 |
| 工具与模块红线 | 总工具 128、写工具 40、模块 20 页/98 能力不变；144 新增 0 个 MCP 工具；`registry.test.ts`、`tool-contract.test.ts`、`deployment-governance.test.ts` 通过 | 通过 |
| IPC 归属 | `ai:listApprovalGrants` / `ai:revokeApprovalGrant` 校验 `event.sender` 归属与当前活跃 `agentSessionId`；非 owner 调用拒绝 | 通过 |

## 三、未覆盖 / 环境限制（如实记录）

- 未连接真实 Linux SSH 主机、真实 Kubernetes 集群或真实模型；SSH/K8s/模型均通过 Mock ACP/IPC 与隔离桌面验证。
- 未进行真实桌面人工点击走查（仅由隔离 Electron 冒烟、渲染组件测试和隔离构建覆盖）。
- 可选异步 AI 风险润色（≤3s）未接入真实模型，当前使用确定性零延迟引擎 + `heuristic_fallback` 诚实标题；未验证真实模型延迟体感与语义润色质量。
- 初始化主工作区时，144 改动来自 `Yang-root/144-agent-risk-approval-card` 工作树的未提交态复制；本报告基于复制后主工作区实跑门禁，未执行 commit/push 或跨分支合并操作。

## 四、待联调项（不计入通过）

| 编号 | 内容 | 状态 |
| --- | --- | --- |
| T144-R1 | 真实外部 LLM + 真实 SSH/K8s 主机端到端：对话内风险卡片、允许一次/本次对话允许、退回修改二次规划、硬拒绝与超时/漂移实测 | **待联调** |
| T144-R2 | 可选异步 AI 风险润色（≤3s）延迟体感与不降级静态风险的联调验证 | **待联调** |
| T144-R3 | 真实桌面多窗口/面板收起/非 Agent 页顶部提醒条的人工交互验收 | **待联调** |

## 五、复现命令

```powershell
cd "G:\agent运维工具\apps\desktop"
npm run typecheck
npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3
npx vitest run src/main/ai/risk-policy.test.ts src/main/ai/approval-preview.adapter.test.ts src/main/ai/session-approval.store.test.ts src/main/ai/approval-144-e2e.test.ts src/renderer/src/components/ai/AgentApprovalCard.test.tsx --maxWorkers=3
npx electron-vite build --outDir "G:\agent运维工具\apps\desktop\node_modules\.cache\opswharf-144\build"
npx electron scripts/smoke-approval-card.cjs "G:\agent运维工具\apps\desktop\node_modules\.cache\opswharf-144\build"
npx electron scripts/smoke-navigation.cjs "G:\agent运维工具\apps\desktop\node_modules\.cache\opswharf-144\build"
```
