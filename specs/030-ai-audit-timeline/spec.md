# 030 会话审计与回溯（P5.6）

> 新增阶段 P5.6。上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 依赖：P5.4.1 审计日志、P5.4.2 治理策略、AI 双模式会话。

## 1. 背景与目标

现有 AI 审计只写入 `ai-audit.jsonl` 并支持 CSV 导出：

* 审计条目没有会话 ID，无法按会话过滤；
* 没有界面读取审计，只能导出后用 Excel 查看；
* 会话消息保存在 `localStorage`（每种模式最近 60 条），没有时间戳，无法与工具调用对齐。

本增量新增「会话审计与回溯」：

1. 审计条目补充 `sessionId`，Agent 工具调用与审批记录关联当前 Agent 会话。
2. 新增只读 IPC `ai:audit`，按会话过滤，返回最近 N 条（默认 500，最大 1000）。
3. AI 面板新增「审计与回溯」入口，打开全屏浮层：
   * **时间线**：本地消息（提问 / 回复）与当前会话审计事件按时间倒序合并，支持关键字过滤。
   * **审计**：审计条目列表，支持当前会话 / 全部、全部 / 失败 / 拒绝筛选，参数与错误可展开查看。
   * 复用现有 CSV 导出。
4. 新消息补充 `at` 时间戳并持久化；旧消息缺少时间戳时仍可显示（排在时间线末尾）。

### 不做

* 不归档已废弃的历史 ACP 会话，不做历史会话列表与重新打开。
* 不回放工具执行、不提供“重放”按钮。
* 不改变审计保留策略（JSONL 持续追加）、不自动清理。
* 不记录 prompt 正文到审计；参数仍先脱敏再截断。

## 2. 契约（`src/shared/api.ts`）

```ts
export type AiAuditSource = 'agent' | 'user' | 'diagnosis'
export type AiAuditStatus = 'ok' | 'error'
export type AiAuditApproval = 'allowed' | 'denied' | 'not_required'

export interface AiAuditRecord {
  at: string
  source: AiAuditSource
  tool: string
  /** 关联的 AI 会话；旧记录或非 AI 来源为空 */
  sessionId?: string
  connectionId?: string
  status: AiAuditStatus
  durationMs: number
  args?: string
  error?: string
  approval?: AiAuditApproval
  confirmedBy?: string
}

export interface AiAuditQueryInput {
  sessionId?: string
  limit?: number
}
```

`DesktopApi.ai` 新增 `audit: (input?: AiAuditQueryInput) => Promise<AiAuditRecord[]>`。

## 3. 主进程

* `audit-format.ts`：`AiAuditEntry` 改为 `AiAuditRecord` 的别名；CSV 新增「会话ID」列；新增纯函数 `selectAuditEntries(entries, input)`：按 `sessionId` 过滤、取最近 `limit` 条、limit 限制 1–1000（默认 500）。
* `audit-export.ts`：新增 `listAiAudit(input)`，读取 JSONL、容错解析、调用 `selectAuditEntries`；现有 CSV 导出复用解析逻辑。
* `ai.controller.ts`：注册 `ai:audit`；`preload` 暴露 `audit`。
* `engine.ts`：
  * 工具审计回调写入 `sessionId: this.agentSessionId`。
  * `session/request_permission` 审批审计写入请求的 `sessionId`。
  * 用户写操作与诊断剧本审计不强制会话 ID（无则显示为「未关联会话」）。

## 4. 渲染层

### 消息时间戳（`stores/ai.store.ts`）

* `AiMessage` 新增 `at?: string`。
* 用户消息与助手占位消息创建时写入 ISO 时间；持久化读取兼容旧数据。
* 不改变 60 条 / 20000 字上限。

### 时间线模型（`lib/ai-timeline.ts`）

```ts
export type AiTimelineItem =
  | { kind: 'message'; id: string; at: string | null; role: 'user' | 'assistant'; text: string; thought?: string }
  | { kind: 'tool'; id: string; at: string; record: AiAuditRecord }

export function buildAiTimeline(messages, audit, keyword?: string): AiTimelineItem[]
export function filterAuditRecords(audit, options: { status: 'all' | 'error' | 'denied'; keyword?: string }): AiAuditRecord[]
```

* 时间线按 `at` 倒序；无时间戳的旧消息排在末尾。
* 关键字匹配消息正文 / thought、工具名、参数、错误、连接 ID，大小写不敏感。
* `filterAuditRecords`：`error` 匹配 `status === 'error'` 或 `approval === 'denied'`；`denied` 仅 `approval === 'denied'`。

### 审计浮层（`components/ai/AiAuditDialog.tsx`）

* 位置：AI 面板内 `absolute inset-x-0 top-12 bottom-0 z-30`，不遮挡标题栏。
* 头部：标题、模式、当前会话短 ID、刷新、导出、关闭。
* Tab：时间线 / 审计。
* 时间线：当前会话审计 + 本地消息；关键字搜索；消息展示角色、时间、正文（超长滚动）、工具事件展示状态 / 审批 / 耗时 / 连接 / 参数。
* 审计：当前会话 / 全部范围，全部 / 失败 / 拒绝筛选；条目支持展开参数与错误；显示会话短 ID。
* 加载、错误、空状态；打开时自动拉取，范围切换重新拉取。
* 入口：AI 面板标题栏新增「会话审计与回溯」按钮（`History` 图标），与治理浮层互斥。

## 5. 测试与验证

* `audit-format.test.ts` 扩展：`selectAuditEntries` 的会话过滤、limit 截取、默认值与上限；CSV 新列。
* 新增 `ai-timeline.test.ts`：合并排序、旧消息无时间戳、关键字过滤、审计状态 / 拒绝筛选。
* 三项验证：`cd apps/desktop; npm run typecheck; npm test; npm run build`。
* 手工验收：P5.6-01 至 P5.6-06。

## 6. 验收用例

| 编号 | 用例 | 预期 |
|---|---|---|
| P5.6-01 | Agent 执行只读工具后打开审计 | 当前会话出现工具条目，含耗时、参数、状态 |
| P5.6-02 | 触发写工具审批并拒绝 | 审计出现 `approval` 事件，可筛选「拒绝」 |
| P5.6-03 | 切换到「全部」 | 可看到其他会话与未关联会话记录 |
| P5.6-04 | 时间线 | 提问、回复与工具事件按时间倒序合并；新消息带时间 |
| P5.6-05 | 关键字搜索 | 仅保留命中工具名 / 参数 / 消息正文的条目 |
| P5.6-06 | 导出 CSV | 含「会话ID」列，旧记录该列为空 |

## 7. 风险与取舍

| 风险 | 影响 | 应对 |
|---|---|---|
| 旧审计无 sessionId | 当前会话视图看不到历史记录 | 「全部」范围保留旧记录，显示为未关联 |
| 消息无 sessionId | 时间线无法严格区分历史会话 | 明确为「本地消息历史 + 当前会话审计」；新增消息仅补时间戳 |
| 审计文件持续增长 | 读取变慢 | 仅返回最近 500/1000 条；解析按行容错 |
| JSONL 明文含参数 | 敏感信息 | 沿用 `maskSensitive` + 1000 字截断，不记录 prompt 正文 |
