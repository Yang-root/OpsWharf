# 048 版本化处理手册与工具注册（BASE-08）

> 状态：首期完成（自定义编辑器待补）　　spec 编号：048　　对应待办：BASE-08
> 关联：[044 受控脚本执行](../044-controlled-script-execution/spec.md)、[049 服务管理](../049-server-service-management/spec.md)

## 1. 目标

把重复排障步骤固化为可版本化的处理手册（runbook），并用统一工具注册表约束每一步能做什么：

- 手册包含参数、步骤、前置条件、验证条件与恢复步骤。
- 每一步只能调用注册表中的工具，未知工具默认拒绝。
- 工具声明 `read / write` 类型、输入字段与审批要求；写步骤必须逐项审批。
- 执行历史记录手册版本、连接、参数键名、每步状态与输出摘要。
- 首期内置只读手册（服务状态 + 日志 + 主机指标），并支持调用服务动作写步骤。

## 2. 范围

### 做

- 工具注册表：`service.status`、`service.logs`、`service.action`、`ssh.metrics`、`docker.ps`。
- 手册模型：名称、版本、参数、步骤、验证、恢复；保存最近 5 个版本。
- 执行引擎：顺序执行、步骤超时、失败停止、前置条件、执行后验证、写步骤审批。
- 内置手册：服务健康检查、主机资源巡检、容器健康检查。
- 界面：左侧「处理手册」视图，列表、详情、运行、执行历史。
- Agent：`ops_runbook_list` / `ops_runbook_detail` 只读，`ops_runbook_run` 对含写步骤的手册强制审批。

### 不做

- 任意脚本/命令作为步骤、跨主机并行、定时自动执行、失败自动回滚。
- 手册市场、远程同步、可视化编排。

## 3. 接口

```ts
type RunbookToolId = 'service.status' | 'service.logs' | 'service.action' | 'ssh.metrics' | 'docker.ps'

interface RunbookParameter { name: string; label: string; type: 'string' | 'number' | 'boolean'; required: boolean; default?: string | number | boolean }
interface RunbookStep { id: string; title: string; tool: RunbookToolId; params: Record<string, unknown>; timeoutMs?: number }
interface RunbookDefinition {
  id: string; name: string; version: number; description: string
  parameters: RunbookParameter[]; steps: RunbookStep[]
  verification?: RunbookStep[]; recovery?: RunbookStep[]
  builtin: boolean; createdAt: string; updatedAt: string
}
interface RunbookRunInput { runbookId: string; connectionId: string; values: Record<string, string | number | boolean> }
interface RunbookStepResult { stepId: string; title: string; tool: RunbookToolId; status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'; summary?: string; error?: string; durationMs?: number }
interface RunbookRunSummary { id: string; runbookId: string; runbookName: string; runbookVersion: number; connectionId: string; connectionName: string; status: 'running' | 'succeeded' | 'failed' | 'cancelled'; steps: RunbookStepResult[]; startedAt: string; finishedAt?: string }
```

IPC：`runbooks:list`、`runbooks:detail`、`runbooks:save`、`runbooks:remove`、`runbooks:run`、`runbooks:runs`、`runbooks:runDetail`。

## 4. 安全

- 工具 ID 必须存在于注册表；步骤参数按工具声明的 schema 校验，未知字段拒绝。
- `service.action` 只允许 `start/stop/restart/reload`；执行前必须生成预览并带审批标识。
- 生产连接的动作步骤必须输入连接名；任何一步失败停止后续步骤。
- 审计记录手册 ID、版本、步骤 ID、工具、连接、环境、结果；参数只记录键名与敏感标记，不记录值。

## 5. 验收

| 编号 | 用例 | 预期 |
|---|---|---|
| R-01 | 内置手册列表与详情 | 版本、参数、步骤完整 |
| R-02 | 只读手册执行 | 步骤顺序执行，输出摘要与历史落盘 |
| R-03 | 未知工具/非法参数 | 保存与执行均拒绝 |
| R-04 | 写步骤无审批 | 拒绝执行 |
| R-05 | 生产连接名错误 | 拒绝写步骤 |
| R-06 | 步骤失败 | 停止后续步骤，状态 failed，不冒充成功 |
| R-07 | 验证步骤失败 | 整体 failed，保留已执行步骤 |
| R-08 | 版本保存 | 版本递增，仅保留最近 5 版 |
| R-09 | Agent 只读工具 | scope 外连接拒绝 |
| R-10 | 构建与回归 | typecheck/build/test 通过 |
