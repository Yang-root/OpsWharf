# 025 多 Agent 协作（P5.4.4）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 本 spec 覆盖 P5.4.4：本地只读协作编排（主）+ 专家角色（保底）。dsh 子代理作为 P5.4.5 独立增量，默认不启用。

## 1. 背景与目标

P5.4.1–P5.4.3 让 Agent 能诊断、优化 SQL 并携带连接记忆，但一次排查仍靠模型逐个调用工具：先查 SQL，再取主机指标，再看任务历史，串行等待，且不同专家场景缺少固定的关注点。

本增量提供两种协作能力，均不扩大执行面：

1. **只读协作编排（主）**：新增 `ops_collaborate` 工具。模型一次提交最多 4 个白名单只读取证子任务，主进程按 scope 校验、限并发、限时并行执行，逐任务审计，完整结果推送工作区，摘要回给模型汇总。
2. **专家角色（保底）**：Agent 模式提供「通用 / DBA / 主机 / 巡检」角色选择，仅在 prompt 前追加固定角色指令与建议工具，不改变 scope、审批与工具集。

### 明确不做（本增量）

* 不启用 dsh `subagent` / `agent-team` / 任意子会话；子代理列入 P5.4.5，默认关闭并单独验收。
* 不提供写操作协作：子任务白名单全部只读；`sql_query` 走现有只读守卫，写语句直接失败且不进入审批。
* 不做跨子任务结果拼接 SQL、不做自动重试、不做递归协作。
* 角色不改变系统工具集，不绕过 scope / 审批，不影响 Copilot。
* 不新增任意命令、文件或网络能力。

## 2. 用户故事

1. 作为值班用户，我问「订单库昨天为什么慢」，Agent 用一次 `ops_collaborate` 并行查 SQL 结果、主机负载与最近任务记录，再汇总原因，而不是串行等待。
2. 作为 DBA，我切到「DBA 专家」角色提问，Agent 优先使用 EXPLAIN、诊断剧本与只读查询，并围绕索引、锁、慢查询组织结论。
3. 作为主机运维，我切到「主机专家」角色，Agent 优先看负载、内存、磁盘与目录，而不是先查 SQL。
4. 作为巡检负责人，我用「巡检专家」角色询问最近失败任务，Agent 引用运行记录并给出待办建议。
5. 作为安全人员，我确认协作子任务都在当前 scope 内，写语句被拒绝，审计中每个子任务都有独立记录。
6. 作为用户，协作结果自动出现在工作区，对话里只有摘要，不刷屏。

## 3. 设计与规则

### 3.1 `ops_collaborate` 契约

```ts
type CollaborationKind =
  | 'sql_query'
  | 'redis_overview'
  | 'ssh_metrics'
  | 'diagnosis'
  | 'task_history'

interface CollaborationTaskInput {
  id: string                 // 1–32，字母数字-_，任务内唯一
  kind: CollaborationKind
  connectionId?: string      // 除 task_history 外必填
  sql?: string               // sql_query 必填
  playbookId?: string        // diagnosis 必填
  sshConnectionId?: string   // diagnosis 可选
  limit?: number             // task_history 1–20，默认 5
}

interface CollaborationToolInput {
  tasks: CollaborationTaskInput[]   // 1–4 个
}

interface CollaborationTaskResult {
  id: string
  kind: CollaborationKind
  ok: boolean
  durationMs: number
  summary: string
  error?: string
}

interface CollaborationToolResult {
  displayedIn: 'chat' | 'workspace'
  note: string
  tasks: CollaborationTaskResult[]
  succeeded: number
  failed: number
}
```

工具描述要求：

* 「一次提交相互独立的只读取证任务；有依赖的任务请分多次调用。」
* 「最多 4 个；SQL 只能是单条只读语句；结果会自动展示在工作区。」
* 「任务失败不影响其他任务；根据摘要决定是否补查。」

### 3.2 子任务执行规则

| 规则 | 值 |
|---|---|
| 最大任务数 | 4；0 或超过 4 拒绝 |
| 并发 | 2 |
| 单任务超时 | 30 秒 |
| 整体超时 | 60 秒 |
| 作用域 | 每个 `connectionId` / `sshConnectionId` 先 `assertInScope`；越界任务标记失败 |
| 只读 | `sql_query` 复用现有只读守卫；写语句、DDL、多语句直接失败 |
| 递归 | 不允许 `kind=collaborate`；未知 kind 拒绝 |
| 审计 | 每个子任务一条 `collab:<kind>`，带 connectionId、状态、耗时、脱敏参数 |
| 记忆 | 成功后按连接记录（复用 `remember`），摘要为任务摘要 |
| 工作区 | SQL 推查询结果；Redis / SSH 推对应视图；诊断推诊断报告；任务历史仅回摘要 |
| 聊天 | 只返回每个任务的 id / kind / 状态 / 耗时 / 一行摘要 / 错误，不返回结果行 |

### 3.3 各类型适配（复用现有服务）

| kind | 服务入口 | 必填参数 | 摘要 |
|---|---|---|---|
| `sql_query` | 与 `ops_mysql_query` 相同的只读查询入口 | connectionId、sql | `返回 N 行，耗时 Xms` |
| `redis_overview` | Redis 概览服务 | connectionId | `Redis 版本，N 个库` |
| `ssh_metrics` | SSH 指标服务 | connectionId | `负载 X，内存 Y%` |
| `diagnosis` | `runDiagnosis` | connectionId（作为 sqlConnectionId）、playbookId、sshConnectionId? | 诊断结论首行 |
| `task_history` | `listScheduledRuns` + `selectRunHistory` | connectionId?、limit? | `N 条运行，失败 M 条` |

参数缺失、剧本不存在、连接类型不匹配均返回该任务失败，不抛整体错误。

### 3.4 专家角色

```ts
type AiExpertRole = 'general' | 'dba' | 'host' | 'inspection'
```

* `AiPromptInput` 增加 `role?: AiExpertRole`；缺省 `general`。
* 主进程在用户文本前拼接固定角色段（纯函数 `composeRolePrompt`）：

```text
## 当前角色：DBA 专家
- 优先使用只读查询、EXPLAIN、SQL 优化与 MySQL / PostgreSQL 诊断剧本。
- 关注慢查询、索引、锁等待、连接数与执行计划；结论先给原因，再给可验证的只读 SQL。
- 不执行写操作；需要变更时说明方案，由用户自行决定。
- 结果只概述关键指标，不罗列数据行。
```

* 角色仅追加提示，不改变工具集、scope、审批与模型。
* 未知角色回退 `general`。
* Copilot 不使用角色。

| 角色 | 关注点 | 建议工具 |
|---|---|---|
| 通用 | 现有行为 | 全部只读工具 |
| DBA | 慢查询、索引、锁、连接数 | 查询、EXPLAIN、对比、MySQL/PG 诊断、协作 |
| 主机 | 负载、内存、磁盘、目录 | SSH 指标、目录、SSH 诊断、协作 |
| 巡检 | 任务运行、失败连接、趋势 | 任务历史、诊断剧本、指标、协作 |

### 3.5 界面

* Agent 模式输入框上方左侧状态行新增角色选择（原生 `select`，宽度约 88px，选项：通用 / DBA / 主机 / 巡检）。
* 角色存入 `ai.store` 并用 `localStorage` 持久化（key：`ops-ai-role`）；Copilot 模式不显示。
* 发送 Agent 消息时传 `role`；切换角色只影响后续消息。
* 协作结果沿用现有工作区动作，不新增面板。

## 4. 契约变更

```ts
// src/shared/api.ts
export type AiExpertRole = 'general' | 'dba' | 'host' | 'inspection'

export interface AiPromptInput {
  sessionId: string
  text: string
  scopeConnectionIds?: string[]
  role?: AiExpertRole
}
```

`AiWorkspaceAction` 不新增类型，复用现有 query / redis / ssh / diagnosis 动作。

## 5. 实现要点

### 新增

| 文件 | 职责 |
|---|---|
| `src/main/ai/collaboration.model.ts` | 任务规范化与校验、并发池（注入 executor）、超时包装、结果汇总（纯函数） |
| `src/main/ai/collaboration.ts` | 把子任务映射到现有服务、推送工作区、审计与记忆回调 |
| `src/main/ai/roles.ts` | 角色定义、`composeRolePrompt`、未知角色回退 |
| `src/main/ai/collaboration.model.test.ts` | 规范化、并发上限、超时、scope 失败、汇总 |
| `src/main/ai/roles.test.ts` | 角色段内容、顺序、回退 |

### 修改

* `src/shared/api.ts`：`AiExpertRole`、`AiPromptInput.role`。
* `src/main/ai/mcp/tools.ts`：新增 `ops_collaborate`，接入 `collaboration.ts`；工具仍经 `guarded` 审计（整体一条 + 子任务各一条）。
* `src/main/ai/engine.ts`：prompt 时按 role 调用 `composeRolePrompt`；记忆注入顺序为「角色段 → 用户文本 → 记忆块」。
* `src/renderer/src/stores/ai.store.ts`：`role` 状态、`setRole`、localStorage 持久化、`send` 传 role。
* `src/renderer/src/components/ai/AiPanel.tsx`：角色选择器（仅 Agent）。
* `src/renderer/src/components/ai/` 无需新增组件。
* `specs/014-p5-roadmap/spec.md`、`docs/开发计划.md`：登记 P5.4.4 与 P5.4.5 计划。

## 6. 安全与回归

* 只读：`sql_query` 复用只读守卫，写语句无法进入协作；无写类 kind。
* scope：每个连接参数先校验；越界任务失败且不发起连接；`task_history` 复用 024 的裁剪逻辑。
* 并发与超时：最多 2 并发、单任务 30s、整体 60s，避免连接池与模型等待失控。
* 审计：整体调用 + 每个子任务各一条；写工具仍然逐次审批，本增量不改变审批。
* 记忆：只记录成功任务与脱敏摘要，不存结果行。
* 提示注入：角色段固定且位于用户文本之前；协作结果作为工具结果返回，不拼接为指令。

## 7. 测试与验证

* `collaboration.model.test.ts`：任务数上限、id 唯一、kind 白名单、scope 越界、并发不超过 2、超时标记失败、结果汇总。
* `roles.test.ts`：四个角色段包含只读约束；未知角色回退；用户文本在角色段之后。
* `tools.ts` 的 `ops_collaborate` 不做 Electron 集成测试，由纯逻辑测试覆盖。
* 三项验证：`cd apps/desktop; npm run typecheck; npm test; npm run build`。

## 8. 验收用例

| 编号 | 用例 | 预期 |
|---|---|---|
| P5.4-39 | Agent 一次提交 SQL + SSH + 任务历史 3 个子任务 | 并行执行，聊天仅摘要，工作区出现查询与指标 |
| P5.4-40 | 提交 5 个子任务 | 工具拒绝并提示最多 4 个 |
| P5.4-41 | 子任务 connectionId 不在 scope | 该任务失败，不发起连接，其他任务正常 |
| P5.4-42 | 子任务 SQL 为 UPDATE | 该任务失败，不进入审批 |
| P5.4-43 | 一个子任务超时 | 标记失败，整体仍返回其他结果 |
| P5.4-44 | 审计导出 | 整体调用与每个子任务均有记录 |
| P5.4-45 | 切换到「DBA 专家」提问 | Prompt 含固定角色段，工具集与审批不变 |
| P5.4-46 | 未知角色值 | 回退通用角色 |
| P5.4-47 | Copilot 模式 | 不显示角色选择，Prompt 不含角色段 |
| P5.4-48 | 重启应用 | 角色选择保持上次值 |

## 9. 风险与取舍

| 风险 | 影响 | 应对 |
|---|---|---|
| 模型一次提交相互依赖的任务 | 部分失败 | 工具描述要求独立任务；失败摘要引导补查 |
| 并发查询压垮连接池 | 连接超时 | 并发上限 2、单任务 30s、整体 60s |
| 协作结果过大 | 上下文膨胀 | 聊天只回摘要，完整结果落工作区 |
| 角色提示与工具能力不匹配 | 模型反复尝试不可用工具 | 角色段只写建议，不声明不存在的能力 |
| 子代理能力缺口 | 自主编排弱于 dsh 子代理 | 作为 P5.4.5 独立增量，单独设计子会话治理 |
