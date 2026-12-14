# 049 服务器与应用服务管理（INF-01）

> 状态：首期完成（真实 systemd 启停待补验）　　spec 编号：049　　对应待办：INF-01
> 关联：[044 受控脚本执行](../044-controlled-script-execution/spec.md)、[045 Docker 受控部署](../045-docker-compose-deploy/spec.md)

## 1. 目标

在已有 SSH 连接上提供 Linux 服务只读查询与审批后变更：

- 查询 systemd 单元或指定进程/端口的运行状态、PID、监听端口与最近日志。
- 查看系统日志（journal）或白名单内应用日志文件尾部。
- `start / stop / restart / reload` 必须先生成 60 秒一次性预览，执行时复核连接、单元与状态；生产连接需逐字输入连接名。
- 所有动作写入 AI 审计；Agent 工具强制审批。

首期只支持 Linux/POSIX，不做 Windows 服务、多主机批量、服务安装与配置文件修改。

## 2. 范围

### 做

- `systemd` 后端：状态、主 PID、端口、进程、journal 日志、动作。
- `process` 后端：按安全字符集进程名或端口查询，只读；不提供动作。
- 日志文件：仅 `/var/log/` 下绝对路径，拒绝 `..` 与符号链接越界由 SSH 侧自然权限兜底。
- 服务面板：状态卡片、日志、动作确认、错误提示。
- Agent：`ops_service_status`、`ops_service_logs` 只读；`ops_service_action` 强制 `ask` 审批。

### 不做

- Windows / macOS 服务、systemd 单元文件编辑、服务安装/卸载。
- 远程 sudo 提权、任意 shell 命令、配置文件修改、批量多主机。
- 进程后端启停；避免无法验证归属的进程被杀。

## 3. 接口

```ts
type ServiceBackend = 'systemd' | 'process'
type ServiceAction = 'start' | 'stop' | 'restart' | 'reload'

interface ServiceStatusInput { connectionId: string; unit: string; backend?: ServiceBackend; pattern?: string; port?: number }
interface ServiceStatus {
  connectionId: string; unit: string; backend: ServiceBackend
  state: 'active' | 'inactive' | 'failed' | 'unknown'
  subState: string; loadState: string; unitFileState: string
  mainPid: number | null; ports: number[]; processes: { pid: number; user: string; command: string }[]
  detail: string; checkedAt: string
}
interface ServiceLogsInput { connectionId: string; unit: string; lines?: number; file?: string }
interface ServiceLogsResult { text: string; truncated: boolean; source: 'journal' | 'file' }
interface ServiceActionPrepareInput { connectionId: string; unit: string; action: ServiceAction }
interface ServiceActionPreview { previewId: string; expiresAt: string; connectionId: string; connectionName: string; env: Environment; unit: string; action: ServiceAction; currentState: string }
interface ServiceActionExecuteInput { previewId: string; approvalId?: string; confirmedName?: string }
interface ServiceActionResult { ok: boolean; message: string; status?: ServiceStatus }
```

IPC：`service:status`、`service:logs`、`service:prepareAction`、`service:executeAction`。

## 4. 安全与校验

- `unit`：`^[A-Za-z0-9_.@:-]{1,128}$`；`pattern`：`^[A-Za-z0-9_.@/:-]{1,128}$`；端口 1–65535。
- 命令由固定模板拼装，单元名必须经 `posixQuote`；不接受任意命令字符串。
- 预览 60 秒、一次性；执行时重新读取连接与当前状态。
- 生产连接必须 `confirmedName === connection.name`。
- 不记录命令输出正文与凭据到审计；只记录单元、动作、连接、环境、结果。

## 5. 验收

| 编号 | 用例 | 预期 |
|---|---|---|
| S-01 | 查询 systemd 服务状态 | 返回状态、PID、端口、进程与详情 |
| S-02 | 查询进程/端口 | 按 pattern/port 返回匹配进程，无匹配为空 |
| S-03 | 查看 journal 与日志文件 | 返回尾部内容，超限截断 |
| S-04 | 动作预览过期/重复执行 | 拒绝 |
| S-05 | 生产连接名错误 | 拒绝执行 |
| S-06 | Agent 动作无审批/审批拒绝 | 拒绝执行 |
| S-07 | 非法 unit/pattern/port | 参数校验拒绝 |
| S-08 | 动作后验证 | 返回最新状态；未达到目标状态时如实标记失败 |
| S-09 | 构建与回归 | typecheck/build/test 通过 |
