# 026 子代理实验（P5.4.5）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 本 spec 覆盖 P5.4.5：dsh 同进程 spawn 子代理的**默认关闭**实验开关。P5.4.4 已交付本地只读协作编排，本增量不替代它。

## 1. 背景与目标

P5.4.4 的 `ops_collaborate` 由主进程按白名单并行执行只读取证任务，智能编排仍由主 Agent 单会话完成。dsh 自带 `subagent` 能力，可让模型自行派生只读子代理并并行调查；但它会继承当前 ops profile 的全部工具（含写工具），且 ACP 客户端看不到子会话事件。因此本增量只做**受控实验**：

1. 治理策略新增 `subagentEnabled`，默认 `false`，保持现有能力边界不变。
2. 开启后 profile 启用同进程 spawn 子代理：`maxDepth=1`、`maxActiveSubagents=2`，只开放 `subagent` 工具；`agent-team`、`fork`、`subagent-control`、`workflow` 继续禁用。
3. 开关变更**需重启应用**生效；治理浮层展示风险说明。
4. 明确实验限制：子代理继承 scope 与全部 ops 工具（写工具仍逐次审批）；审计可记录工具调用但**无法区分主 / 子会话**；子代理 token 不计入用量面板。

## 2. 范围（做 / 不做）

### 做

1. 新增 `resources/dsh/profiles/ops/cordis.subagent.patch.yml`：在下发 patch 基础上启用 `subagent`、`subagent-spawn-in-process`、`tool-subagent` 三行，并写入并发与深度上限；其余内容与标准 patch 完全一致。
2. `ensureOpsProfile(subagentEnabled)` 按开关选择 patch 文件，写入目标 `cordis.patch.yml`，哈希标记随内容变化。
3. `AiGovernancePolicy` 增加 `subagentEnabled`（默认 `false`）；`ai-governance.json` 解析与写入兼容旧文件。
4. 治理浮层新增「允许子代理（实验）」开关与三行风险说明；变更后提示「重启应用生效」。
5. 引擎启动时按策略同步 profile；`agentToolsHash` 拼接子代理开关，开关变化后不复用旧 Agent 会话。
6. 策略变更审计包含 `subagentEnabled`。
7. 单元测试：策略默认值与解析、两种 profile 的 patch 选择与内容、开关切换重写。

### 不做

* 不默认开启；首次升级后仍为关闭。
* 不开放 `agent-team`、`fork`、`subagent-control`、`subagent` 递归（`maxDepth=1`）。
* 不为子代理新增独立 preset、独立 MCP server 或独立 scope；子代理继承当前 prompt 的 scope。
* 不尝试区分主 / 子会话的审计归属；不统计子代理 token 与成本。
* 不在界面上展示子代理实时时间线（ACP 不转发子会话事件），只展示主 Agent 最终汇总。
* 不修改写工具审批；子代理调用写工具仍需逐次审批与生产确认。

## 3. 用户故事

1. 作为安全负责人，我确认默认安装不会出现 `subagent` 工具，现有边界不变。
2. 作为高级用户，我在治理浮层打开「允许子代理（实验）」，重启后让 Agent 自行拆分两条独立排查线，最多同时 2 个子代理。
3. 作为审计人员，我在审计 CSV 中看到策略变更记录了 `subagentEnabled: true`，以及子代理触发的工具调用（无会话归属）。
4. 作为值班用户，我关闭开关并重启，确认 `subagent` 工具消失、旧行为恢复。

## 4. Profile 与配置

### 4.1 新增 patch

`resources/dsh/profiles/ops/cordis.subagent.patch.yml` 与 `cordis.patch.yml` 的差异仅限以下三行（其余逐字一致）：

```yaml
# ── 子代理与工作流 ─────────────────────────────────────────────────────────
# 实验开关：仅启用同进程 spawn，限制深度与并发；其余子代理 / 工作流行保持禁用。
- id: subagent
  config:
    maxActiveSubagents: 2
    maxDepth: 1

- id: agent-team
  disabled: true

- id: tool-agent-team
  disabled: true

- id: subagent-spawn-in-process
  config:
    providerName: spawn

- id: subagent-fork-in-process
  disabled: true

- id: tool-subagent
  config:
    provider: spawn
    toolName: subagent
    maxDepth: 1

- id: tool-subagent-fork
  disabled: true

- id: tool-subagent-control
  disabled: true

- id: ptc-runtime
  disabled: true
...
```

* 不启用 `subagent-model-selection-settings`：子代理沿用主模型，避免新增设置面。
* `session-projection`、`working-directory` 在 base 中已启用，满足 subagent 依赖。

### 4.2 同步规则

`ensureOpsProfile(subagentEnabled = false)`：

1. 源目录固定 `resources/dsh/profiles/ops`（打包后为 `process.resourcesPath/dsh/profiles/ops`）。
2. 选择 `cordis.patch.yml` 或 `cordis.subagent.patch.yml`。
3. 将 `package.json` 与选中的 patch 写入目标 `cordis.patch.yml`。
4. 哈希输入为「package.json + 选中 patch 内容」；内容或开关变化时重写。
5. 只改 profile 清单与补丁，不动 sessions / credentials。

## 5. 治理策略

```ts
export interface AiGovernancePolicy {
  deniedWriteTools: string[]
  requireProdConfirm: boolean
  /** 实验：允许 dsh 派生同进程 spawn 子代理；默认关闭，重启生效 */
  subagentEnabled: boolean
}
```

* 默认 `{ deniedWriteTools: [], requireProdConfirm: true, subagentEnabled: false }`。
* 解析：仅接受布尔，缺失或非法回退 `false`。
* `setPolicy` 写审计：`args` 包含三个字段。
* 引擎启动：`await ensureOpsProfile(policy.subagentEnabled)`。
* `agentToolsHash = toolsFingerprint(tools) + '-sa0|1'`，避免开关变化后恢复旧会话。
* 开关运行中不自动重启；治理浮层明确「重启应用生效」。

## 6. 界面

治理浮层「审批策略」区下方新增实验区：

* 标题：`实验：允许子代理`
* 开关：绑定 `subagentEnabled`，变更即 `ai.setPolicy()`。
* 风险说明（三行小字）：
  1. 「子代理继承当前作用域与全部 ops 工具；写操作仍需逐次审批。」
  2. 「审计可记录工具调用，但无法区分主 / 子会话；子代理 token 不计入用量面板。」
  3. 「需重启应用生效；关闭后恢复现有边界。」
* 开关打开时文字使用警示色。

## 7. 安全与回归

* 默认关闭：标准 patch 继续禁用全部子代理行，能力边界不变。
* 深度与并发：`maxDepth=1`、`maxActiveSubagents=2`；不可递归、不可派生团队。
* scope：子代理复用主进程 MCP server，`this.scope` 在 prompt 期间保持不变，越界连接仍被 `assertInScope` 拒绝。
* 审批：写工具仍走 `guardedWrite` 与 `requestAgentApproval`，生产确认不变；子代理无法绕过。
* 审计：ops 工具调用照常落 `ai-audit.jsonl`；策略变更记录开关值；不声称具备会话归属。
* 用量：`usage_update` 仍按主 / Copilot 会话统计；界面说明子代理 token 不在其中。
* 回滚：关闭开关 + 重启应用即可恢复；必要时删除 `ai-governance.json` 回到默认。

## 8. 实现要点

### 新增

| 文件 | 职责 |
|---|---|
| `resources/dsh/profiles/ops/cordis.subagent.patch.yml` | 启用同进程 spawn 子代理的完整 patch |
| `src/main/ai/profile-patch.ts` | `profilePatchFile(subagentEnabled)` 纯函数，便于测试 |
| `specs/026-subagent-experiment/` | 本 spec 与 tasks |

### 修改

* `src/shared/api.ts`：`AiGovernancePolicy` / `AiPolicyInput` 增加 `subagentEnabled`。
* `src/main/ai/governance.model.ts`：默认值、解析、审计字段。
* `src/main/ai/profile.ts`：`ensureOpsProfile(subagentEnabled)`、按开关选择 patch、哈希计算。
* `src/main/ai/engine.ts`：启动时传入开关；`agentToolsHash` 拼接开关；`setPolicy` 审计包含新字段。
* `src/renderer/src/components/ai/AiGovernancePopover.tsx`：实验开关与风险说明。
* `src/renderer/src/stores/ai.store.ts`：`setPolicy` 输入类型随契约扩展（现有实现透传，无需逻辑变化）。
* `src/main/ai/governance.model.test.ts`、`src/main/ai/profile.test.ts`：扩展用例。
* `specs/014-p5-roadmap/spec.md`、`docs/开发计划.md`：P5.4.5 状态与交付物。

## 9. 测试与验证

* `governance.model.test.ts`：默认 `subagentEnabled=false`；解析 `true`；非法值回退；策略更新保留其他字段。
* `profile.test.ts`：
  - 默认 `ensureOpsProfile()` 写入的 patch 含 `- id: subagent` + `disabled: true`，不含 `maxActiveSubagents`。
  - `ensureOpsProfile(true)` 写入的 patch 含 `maxActiveSubagents: 2`、`maxDepth: 1`，且 `- id: subagent` 后不再是 `disabled: true`。
  - 同一 userData 下先 false 后 true 会重写文件与哈希标记。
* 三项验证：`cd apps/desktop; npm run typecheck; npm test; npm run build`。

## 10. 验收用例

| 编号 | 用例 | 预期 |
|---|---|---|
| P5.4-49 | 默认安装启动 Agent | 无 `subagent` 工具，标准 patch 生效 |
| P5.4-50 | 治理浮层打开实验开关 | 策略落盘，审计含 `subagentEnabled: true`，提示重启 |
| P5.4-51 | 重启后询问可并行的独立排查 | Agent 可派生最多 2 个子代理，深度不超过 1 |
| P5.4-52 | 子代理尝试访问 scope 外连接 | 工具拒绝，审计记录越权错误 |
| P5.4-53 | 子代理请求 UPDATE | 正常弹出审批，未确认不执行 |
| P5.4-54 | 关闭开关并重启 | `subagent` 工具消失，恢复默认边界 |
| P5.4-55 | 查看用量面板 | 子代理 token 不计入，界面提示可见 |
| P5.4-56 | 导出审计 CSV | 策略变更与子代理工具调用均可见（无会话归属） |

## 11. 风险与取舍

| 风险 | 影响 | 应对 |
|---|---|---|
| 子代理可见写工具 | 写操作调用面扩大 | 默认关闭；开启时警示；写工具仍逐次审批与生产确认 |
| 审计无会话归属 | 难以定位子代理行为 | 明确限制；ops 工具参数与连接仍完整记录；后续可评估 dsh 投影事件 |
| 子代理 token 不计入用量 | 成本可见性下降 | 界面说明；以 DeepSeek 控制台为准 |
| ACP 不转发子会话事件 | 无实时时间线 | 只展示主 Agent 汇总；实验定位 |
| 模型滥用委派 | 延迟与成本上升 | `maxDepth=1`、`maxActiveSubagents=2`；persona 提示只读取证 |
| 开关未重启就以为生效 | 行为与预期不一致 | 浮层与策略说明均标注「重启应用生效」 |
