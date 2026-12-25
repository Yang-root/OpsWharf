# 135 Agent 变更预演与幂等检查（135-agent-change-preview-idempotency）测试验收报告

2026-12-25 · 船检（独立验收，不沿用开发自测数字）

- 分支：`Yang-root/135-agent-change-preview-idempotency`（基线 `develop@2ee0572`）
- 工作区：`G:/down/orca/workspaces/agent运维工具/135-agent-change-preview-idempotency`（阶段二全部改动保留在未提交态；按要求本报告**不 commit、不 push**）
- 环境：Windows 11 Pro（10.0.26200）· Node v24.21.0 · Python 3.13.15 · Git Bash
- 工作目录：`apps/desktop`
- 验收结束时：`git log -1` 仍为 `2ee0572`，未产生任何 commit。

## 结论

**有条件通过。**

- **阶段二（§10.1 本地自动化与契约门禁）全部通过**：类型检查、隔离构建、非集成全量单测（212 文件 / 1,975 测试，0 失败、0 跳过）、135 专项与契约 11 组（99/99）均独立实跑通过；额外实跑 `smoke-navigation.cjs` 通过（PASS 083/084/085）。未发现阻塞级缺陷。
- **条件**：§10.2 / `T135-R1～R3` 真实 Linux SSH 端到端走查、真机 TOCTOU 演练及 `118 → 135 → 144` 合流（合并后总工具 128、前 125 项零变化、144 复用预演契约与组件）因无真机环境、144 尚未合流而无法执行，**如实记为「待联调」**，不计入通过；整体发布验收需补齐后判定。
- 未连接真实业务系统、未调用付费模型、未使用真实凭据；全部测试基于 Mock 目标与隔离环境。

## 一、工程门禁（独立实跑）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck`（`tsc --noEmit`） | 通过，0 错误 |
| 隔离构建 | `npx electron-vite build --outDir "G:/down/orca/workspaces/agent运维工具/135-agent-change-preview-idempotency/apps/desktop/node_modules/.cache/opswharf-135-shipcheck/build"` | 退出码 0。产物：`main/index.js` 2,246.57 kB、`preload/index.js` 20.01 kB、`renderer/index.html` 0.77 kB、`renderer/assets/index-i51jEszj.css` 194.52 kB、`index-DNDM5lHZ.js` 4,985.48 kB；仅既有 `INEFFECTIVE_DYNAMIC_IMPORT` 警告（非 135 引入） |
| 非集成全量单测 | `npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3` | **212 passed（212 文件）；1,975 passed（1,975 测试）；0 failed；0 skipped**；耗时 90.25s；135 新增用例无跳过 |
| 135 专项与契约 11 组 | 见下表 | **11 passed（11 文件），99 passed（99 测试），0 failed** |
| 附加回归 | `npx electron scripts/smoke-navigation.cjs <隔离构建目录>` | 退出码 0；`PASS 083` ×2、`PASS 084` ×3、`PASS 085` |

> 说明：隔离构建输出放在 `apps/desktop/node_modules/.cache/opswharf-135-shipcheck/build`（gitignore 覆盖的缓存目录），不污染版本控制文件；验收结束时 `git status` 仅含 135 原有未提交改动与本报告。

### 135 专项与契约单测明细（`--reporter=verbose` 实跑）

| 测试文件 | 通过数 | 关键覆盖（实测用例名摘要） |
| --- | ---: | --- |
| `src/main/services/change-preview.model.test.ts` | 8/8 | 参数白名单与禁止 `revision`/凭据键；`toChangePreviewSummary` 阻断 `blocking` 冲突；三哈希计算确定性；32 KiB / 16 KiB 截断不丢安全字段；分层脱敏（`maskSensitive` + `sshEvidence` + `untrusted: true`）；12 位修订摘要；`isChangeNoopReceipt` 严格校验 |
| `src/main/services/change-preview.service.test.ts` | 11/11 | 联动禁用规则全量覆盖（`resolveEffectiveDeniedTools`）；**连续 40 次只读预演不耗尽写预览池、不消费也不续期既有 `planId`**；Q4 被 114 禁用（含联动）写工具只读预演返回 `conflict + policy_denied (blocking)`；精确 `noop` 覆盖服务/容器/巡检计划/Redis `DEL` 且 DB SQL 保守不判 `noop`；`ops_storage_cleanup` 先校验归属/非受保护/非软链再判 `noop`；`lock_busy` 纯只读锁查询、`revision_mismatch`、多连接越界与 Step 2 硬拒绝槽位；**Step 6 `verifyBeforeCommit` 拦截修订漂移/基线漂移/策略加严**；`ops_k8s_scale_deployment` / `ops_k8s_update_image` 只读 `graphRequest('workloads')` 探查 `uid/replicas/image`；`buildToolPreviewSummary` 拦截任何 `blocking`；参数白名单、空 `scopeRevision`、`ops_sftp_write` 本地前置拦截、`ops_ssh_run_script` `scriptId` 校验与 `finally` 释放；异常路径 `finally` 释放票据且定时器随清理/消费 `clearTimeout` |
| `src/main/ai/mcp/change-preview-tool.test.ts` | 4/4 | M135-3 纯「预演/dry-run」纳入 `readOnlyLocked`、伴随执行允许 `change`；`ops_change_preview` 只读工具在只读/草稿模式可调用，审计仅记主 `connectionId` 与 `{ targetTool, previewId, planHash, previewHash, status, alreadySatisfied, conflictCount, evidenceRef }`；M135-2 `agent-task.service` 对 64 位 hex `actionHash`/`planHash`/`previewHash` 豁免手机号/身份证脱敏；M135-5 & R135-1 `preApprovalBlocked` 精准豁免缺审批号、`ok===true` 永不豁免、`AcpCycle` 保留真实原因与文件类 `finishUnchanged` |
| `src/main/ai/mcp/change-preview-e2e.test.ts` | 6/6 | **P1 E2E**：`ops_change_preview.planHash === 写工具 requestApproval.planHash === preview.planHash`，审批等待期篡改连接报 `revision_mismatch`、远端基线漂移报 `resource_drift`，写入服务零调用；**P2 40/40 覆盖强断言**；5 个写路径精确 `noop` 短路（`ops_file_restore` / `ops_env_init_apply` / `ops_llm_stop` / `ops_llm_uninstall` / `ops_k8s_cluster_import`）；P3 `engine.isApprovalPreviewValid` 拒绝含 `blocking` 冲突/过期/非 ready/哈希不一致；P4 `peekMaintenancePlan` 在 `item.signal?.aborted` 后返回 null；经 `createOpsTools()` 触发 Step 2 `setChangePreviewHardBlockHook`（144 硬拒绝槽位） |
| `src/renderer/src/components/ai/ChangePreviewBlock.test.tsx` | 2/2 | 有 `preview`（12 位修订摘要、diff、包变化、业务中断高亮、回滚提示、`compact`）与旧弹窗无 `preview` 回退 `detail` |
| `src/main/ai/mcp/ssh-maintenance.test.ts` | 31/31 | `ops_file_restore` 与 `ssh-maintenance.py` `{ op: 'read' } -> { before }` 协议对齐：先读 `before` 比对，一致则 `noop` 不调用 `restore` 与审批；备份反向哈希不匹配在审批前拒绝 |
| `src/main/ai/mcp/registry.test.ts` | 6/6 | 总工具 125 → **126**，`changePreview: 1`，其余 17 域计数不变 |
| `src/main/ai/deployment-governance.test.ts` | 8/8 | `WRITE_TOOLS` 保持 **40** 不变；模块能力 20 页/98 能力零改动 |
| `src/main/ai/mcp/tool-contract.test.ts` | 1/1 | 长度 126；前 125 项（`0..124`）名称/顺序/读写标记/哈希零变化；新增 `ops_change_preview` |
| `src/main/ai/cross-module.test.ts` | 13/13 | 既有 13 项全部无回归（dry-run 锁定断言在 `change-preview-tool.test.ts` 中） |
| `src/main/ai/mcp/docker-tool.test.ts` | 9/9 | 容器类工具接入预演/幂等/审批后无回归 |

## 二、契约与治理红线（静态核对 + 测试互证）

| 核对项 | 证据 | 结果 |
| --- | --- | --- |
| 前 125 项工具零变化 | `tool-contract.test.ts.snap` 相对 `2ee0572` 为 **+9 / −0 行**、删除行 0，仅末尾追加 `ops_change_preview` | 成立 |
| 工具注册 | `registry.ts` `EXPECTED_TOOL_ORDER` 末尾追加 `ops_change_preview`，`DOMAIN_FACTORIES` 末尾追加 `changePreview`；`createRegisteredOpsTools` 将全部工具 `inputSchema` 注入 `context.toolSchemas` 供白名单校验；`registry.test.ts` 125→126 | 一致 |
| 写工具与模块红线 | `shared/contracts/write-tools.ts` 未修改；`deployment-governance.test.ts` 8/8 通过（`writes` 长度 40、20 页/98 能力）；`gateway.ts` 的改动仅为 `findDeniedWriteTools` 复用、`peekModulePlan` 只读窥视与票据字段补充，未改页面/能力清单 | 40 项 / 20 页 / 98 能力不变 |
| 无新 IPC / 新页面 | `preload/index.ts`、`controllers/`、路由与页面文件均未改动；`shared/api.ts` 仅追加 `export type * from './contracts/change-preview'`；`ai.ts` / `agent-task.ts` 仅新增可选字段 `preview?`、`preApprovalBlocked?`、`previewHash?`，向后兼容 | 成立 |
| 共享契约冻结 | `shared/contracts/change-preview.ts` 定义 `ChangePreview`、`ChangePreviewSummary`、`ChangeNoopReceipt`、`ChangeConflictSeverity = 'blocking' \| 'warning'`、`previewHash?`、`source?` 等，与规格 §5.1 一致 | 一致 |
| 审计与证据 | `context.ts` 对 `ops_change_preview` 入参先置 `'{}'`，完成后仅写主 `connectionId` 与 `{ targetTool, previewId, planHash, previewHash, status, alreadySatisfied, conflictCount, evidenceRef }`；`evidenceRef` 为 `preview:<uuid>`；写工具命中 `noop` 记 `status:'ok'` 且不标 `approval:'denied'` | 一致 |
| `acp-outcome` / `acp-cycle` | `unchangedTarget` 通过 `isChangeNoopReceipt` + `NOOP_SHORT_CIRCUIT_TOOLS` 泛化（单向依赖 `change-preview.model.ts`）；`finishUnchanged` 覆盖 `ops_sftp_write`/`ops_file_apply`/`ops_file_restore`；`finish` 遇 `preApprovalBlocked` 保留真实原因；`reviewAcpEvents` 仅 `!result.ok && preApprovalBlocked` 豁免缺审批号，`ok===true && write && !approvalId` 永不豁免 | 一致 |

## 三、重点复核证据（对照灯塔 P1–P5 与收口点）

1. **P1 主链路与四点 `planHash` 一致性 / 防 TOCTOU**：
   - `context.ts` 在 `guardedWrite` 中接入 `resolveOrPreviewForWrite`（`reuseOnly: true`）与 `AsyncLocalStorage` 写会话，统一包装 `requestApproval` 注入权威 `planHash`、`previewHash` 与冻结 `ChangePreviewSummary`；
   - 单阶段写工具按 `(taskId, tool, connectionId, canonicalParamsHash)` 复用本轮有效预演，两阶段工具 `planHash === domainPlanHash` 且携带 `previewHash` 双绑定；
   - 自持锁工具在 `withDeploymentLock` 内调用 `verifyWriteCommit` → `verifyBeforeCommit` 复核 `signal`/`scope`/`resolveEffectiveDeniedTools`/`expiresAt`/完整 `fullTargetRevision` 与 `observedDigest` 并单次消费票据；非自持锁工具在审批通过后立即复核；
   - P1 E2E 实测：`preview.planHash === requestApproval.planHash === preview.planHash`，审批等待期篡改连接 → `revision_mismatch`、篡改服务状态基线 → `resource_drift`，两者写入调用次数均为 0。
2. **P2 40/40 `WRITE_TOOLS` 全覆盖与 Step 2 槽位**：
   - `PREVIEWABLE_WRITE_TOOLS = WRITE_TOOLS.map((item) => item.name)`，与 114 写工具清单同源，避免漂移；E2E 强断言 40 个写工具全部纳入预演清单且经统一写通道注入 `ChangePreviewSummary` 与 64 位 `planHash`；
   - Step 2 `setChangePreviewHardBlockHook` 已实现并保留空槽位（生产环境当前无注册者，属规格为 144 预留）；E2E 经 `createOpsTools()` 注入钩子后命中 `precondition_failed` 阻断，证实槽位端到端生效；
   - 5 个新增写路径精确 `noop` 短路（`ops_file_restore` / `ops_env_init_apply` / `ops_llm_stop` / `ops_llm_uninstall` / `ops_k8s_cluster_import`）在 E2E 中验证为审批 0 次、写入 0 次。
3. **P3 `blocking` 冲突三处全阻断**：`toChangePreviewSummary` 调 `assertNoBlockingConflicts`；`buildToolPreviewSummary` 调 `assertNoBlockingConflicts`；`engine.ts` `isApprovalPreviewValid` 对 `preview.conflicts?.some(severity === 'blocking')` 返回 `false`。service 测试与 E2E P3 均通过。
4. **P4 白名单与前置校验**：
   - `ops_change_preview` schema `additionalProperties: false`，仅接受 `tool`（`PREVIEWABLE_WRITE_TOOLS` 枚举）与 `params`；`assertPreviewParamsWhitelisted` 按 `context.toolSchemas` 校验目标工具字段并递归拒绝 `revision`/`expectedRevision`/`password`/`token`/`api_key`/`private_key`/`secret`/`kubeconfig`/`authorization` 等键；
   - 多连接提取 `extractPreviewConnectionIds` 覆盖 `connectionId`、`connectionIds[]`、`backends[].connectionId` 及经计划/发布/故障/模块反查的连接；每个连接逐一 `assertInScope` + `scopeRevision`，`scope !== null` 且缺修订时严格报 `revision_mismatch`；
   - `ops_sftp_write` 适配器在发远端 SSH 前本地校验 `remotePath` 白名单、64 KiB 内容上限与 `sensitiveText`；`ops_ssh_run_script` 以 `try...finally` 统一执行 `assertAgentScript`（覆盖 `scriptId`）；`ops_maintenance` 的 `peekMaintenancePlan` 在 `item.signal?.aborted` 后返回 `null`（E2E P4 验证）。
5. **P5 私有计划池只读窥视与防耗尽**：`deployment-plan` / `llm-deploy` / `maintenance` / `modules/gateway` / `kube` / `load-balancer` / `project-release` 均提供只读 `peekPlan`（不删除、不续期）；`change-preview.service.test.ts` 实测连续 40 次预演不触发池上限，预先生成的合法 `planId` 仍可正常消费且 TTL 未被延长；票据池 `MAX_PREVIEW_CACHE = 64`、`DEFAULT_PREVIEW_TTL_MS = 5min`、`timer.unref()`，清空/淘汰/消费时 `clearTimeout`。
6. **`ops_file_restore` 与 `ssh-maintenance.py` 协议**：模板 `op in ('read', 'search')` 分支返回 `before` 摘要（`ssh-maintenance.py:91-99`）；适配器先 `{ op: 'read' }`，当 `readRes.data.before === input.before` 时判 `noop` 且不调用 `restore` 与审批；`ssh-maintenance.test.ts` 31/31 通过（含备份反向哈希不匹配审批前拒绝）。
7. **UI 与旧弹窗兼容**：`ChangePreviewBlock.tsx` 仅 `import type { ChangePreviewSummary } from '@shared/api'`，无 Store/IPC 依赖，支持 `compact`；`ApprovalDialog.tsx` 在 `request.preview` 存在时嵌入，`previewHash !== planHash` 时展示预演基线；缺省完全回退 `request.detail` `<pre>`，按钮/超时逻辑未改；`ChangePreviewBlock.test.tsx` 2/2 通过。
8. **脱敏豁免与 `preApprovalBlocked` 精准口**：`agent-task.service.ts` `recordEvent` 对 `draft.type === 'approval'` 中 `/^[a-f0-9]{64}$/i` 的 `planHash`/`actionHash`/`previewHash` 逐字回填；`context.ts` 审计与 `acp-outcome.ts` 对 `blocking` 冲突与 `policy_denied` 的判定一致。

## 四、未覆盖 / 环境限制（如实记录）

- 本次仅在 **Windows 11** 实跑；所有 SSH 主机构建、K8s 图谱查询、`ssh-maintenance` 远端文件读写、网关/服务状态均为 Mock，未接触真实 Linux 主机、真实 SSH、真实 K8s 集群。
- `ops_change_preview` 是对真实写工具参数与远端状态的只读探查，Mock 仅验证协议与判定逻辑；真实远端输出差异（如 `ps`/`systemctl`/容器状态格式）需真机确认。
- 144 尚未合流：本分支按 `develop@2ee0572` 注册 126 个工具；`118 → 135 → 144` rebase 后应为 128 个工具、前 125 项零变化与 144 权限卡片复用 `ChangePreviewSummary` / `ChangePreviewBlock.tsx` 的联调尚未执行。
- 审批弹窗真实 Electron 交互（打开/滚动/二次确认点击、生产环境确认框）仅由组件单测与隔离构建覆盖，未做真实桌面人工走查。
- 未对真实模型进行自然语言路由与多轮「预演 → 审批 → 执行 → 复验」对话验证。

## 五、待联调项（不计入通过）

| 编号 | 内容 | 状态 |
| --- | --- | --- |
| T135-R1 | 真实 Linux SSH 主机端到端：纯「预演/dry-run」只读锁定 → `ops_change_preview` 预演文件/服务/容器/Compose 变更 → 现状已满足 `noop` 免审批验证 → 真实变更审批弹窗 `ChangePreviewBlock` 结构化 diff 与回滚核验 | **待联调** |
| T135-R2 | 真机防漂移（TOCTOU）演练：审批窗等待期间在远端修改目标文件/服务状态或连接配置，点击批准后验证锁内 `verifyBeforeCommit` 100% 阻断并提示重新预演 | **待联调** |
| T135-R3 | `118 → 135 → 144` 合流联调：按 `118 → 135 → 144` rebase 后核验总工具 **128**、写工具 **40**、前 125 项快照零变化；144 权限卡片复用 `ChangePreviewSummary` 与 `ChangePreviewBlock.tsx`；7 步冻结管线下 144「本次对话允许」绝不绕过 135 幂等短路、冲突阻断与锁内 TOCTOU 复核 | **待联调** |

## 六、观察项（不阻塞）

1. `setChangePreviewHardBlockHook` 在本分支生产代码中尚无注册者（规格定义为 144 预留的空槽位），当前仅由 E2E/单测注入验证；合流 144 时需确认 144 的硬拒绝规则接入该槽位且测试覆盖。
2. `modules/gateway.ts` 为接入 135 有改动（改用共享 `findDeniedWriteTools`、注册 `peekModulePlan`、票据增加结构化摘要字段），但 `deployment-governance.test.ts` 8/8 通过，20 页/98 能力与既有写入策略判定未变，符合规格。
3. 135 专项中 `cross-module.test.ts` 未新增用例，dry-run 意图锁定断言放在 `change-preview-tool.test.ts`（4/4）；不影响覆盖结论，仅提示测试归属与命名预期略有不同。

## 七、复现命令

```bash
cd "G:/down/orca/workspaces/agent运维工具/135-agent-change-preview-idempotency/apps/desktop"

# 门禁
npm run typecheck
npx electron-vite build --outDir "G:/down/orca/workspaces/agent运维工具/135-agent-change-preview-idempotency/apps/desktop/node_modules/.cache/opswharf-135-shipcheck/build"
npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3

# 135 专项与契约 11 组
npx vitest run \
  src/main/services/change-preview.model.test.ts \
  src/main/services/change-preview.service.test.ts \
  src/main/ai/mcp/change-preview-tool.test.ts \
  src/main/ai/mcp/change-preview-e2e.test.ts \
  src/renderer/src/components/ai/ChangePreviewBlock.test.tsx \
  src/main/ai/mcp/ssh-maintenance.test.ts \
  src/main/ai/mcp/registry.test.ts \
  src/main/ai/deployment-governance.test.ts \
  src/main/ai/mcp/tool-contract.test.ts \
  src/main/ai/cross-module.test.ts \
  src/main/ai/mcp/docker-tool.test.ts --reporter=verbose

# 附加导航冒烟
npx electron scripts/smoke-navigation.cjs "G:/down/orca/workspaces/agent运维工具/135-agent-change-preview-idempotency/apps/desktop/node_modules/.cache/opswharf-135-shipcheck/build"
```
