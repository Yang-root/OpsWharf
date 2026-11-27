# 010 SFTP、隧道与主机监控

## 背景与目标

P4 第二阶段。009 让工具能安全执行写操作；本 spec 补齐远程文件与网络运维能力：

- SFTP 上传 / 下载 / 新建目录，限制在登录用户 home 目录内，越界拒绝；
- 本地端口转发（隧道）可建立、查看、断开，应用退出时统一释放；
- 主机监控常驻采样，界面可查看负载、内存、磁盘、网络趋势，切回 Tab 仍保留历史；
- Agent 增加 SFTP 目录浏览与文件写入工具（写入必须审批），指标工具复用现有 `ops_ssh_metrics`。

## 范围

**做**

- SFTP 上传：主进程弹出本地文件选择框，上传到当前远程目录，同名覆盖。
- SFTP 下载：主进程弹出本地保存框，下载选中的远程文件。
- 新建目录：在当前远程目录下创建，名称不允许包含 `/`、`\`、`.`、`..` 或控制字符。
- 路径白名单：上传、下载、新建目录、Agent 写文件的目标路径必须落在该会话的 home 目录内（`realpath` 后校验）；home 为 `/` 时视为不限制。
- 文件列表只读浏览保持现状，不受白名单限制。
- 隧道：`ssh:openTunnel` / `ssh:closeTunnel` / `ssh:listTunnels`；本地监听 `127.0.0.1`，本地端口支持 0（自动分配）；隧道使用独立 SSH 连接，不占用终端会话。
- 应用退出时关闭全部隧道；窗口销毁时关闭该窗口创建的隧道。
- 主机监控：SSH 会话建立后在主进程每 5 秒采样一次，保留最近 120 个点（约 10 分钟）；新增 `ssh:metricsHistory`。
- 指标新增网络累计字节（`/proc/net/dev` 汇总，排除 lo），主进程换算为 `netRxBps` / `netTxBps`。
- 界面：SSH 工作区新增上传、下载、新建目录、监控面板、隧道对话框。
- Agent 工具：`ops_ssh_list_dir`、`ops_sftp_write`（写文件，走 009 审批与审计）。

**不做**

- SFTP 删除、重命名、移动、批量传输、断点续传、进度条
- 远程端口转发、反向隧道、多跳跳板
- Windows 目标机指标采集（沿用 Linux `/proc` 模板，缺失字段返回 null）
- 监控数据持久化到磁盘（仅进程内环形缓冲）
- 网络拓扑、告警规则

## 用户故事

1. 作为运维，我在 SSH Tab 的目录面板选中本地文件上传到 home 下，完成后列表刷新。
2. 作为运维，我从远程下载日志文件到本地，路径正确、内容一致。
3. 作为运维，我新建一个子目录用于临时文件。
4. 作为运维，我尝试上传到 `/etc`，系统拒绝并说明仅允许 home 目录。
5. 作为运维，我建立 `127.0.0.1:13306 → db.internal:3306` 的本地转发，本机客户端可连接；不用时断开并释放端口。
6. 作为运维，我切回 SSH Tab 时，监控面板能看到过去几分钟的负载与网络趋势。
7. 作为运维，我让 Agent 写一个临时脚本到 home，界面弹出审批；拒绝后文件不存在。

## 界面与交互

### SSH 工作区工具栏

- `上传`：SFTP 可用且已连接时显示；点击后弹出本地文件选择。
- `下载`：选中文件后可用；目录不可下载。
- `监控`：切换监控面板。
- `隧道`：打开隧道对话框。
- 传输或建目录结果在目录面板底部显示一行提示；失败显示错误。

### 目录面板

- 单击文件选中（高亮），单击目录进入。
- 新建目录：面板顶部出现输入行，Enter 或「确定」创建，Esc 或「取消」收起。
- 底部提示从「只读浏览」改为传输与白名单说明。

### 监控面板

- 位于终端下方，高约 160px，四列：负载、内存、磁盘、网络。
- 每列显示最新值 + 最近 120 点折线（SVG，无第三方图表依赖）。
- 数据每 5 秒刷新；断开后显示「暂无采样」。

### 隧道对话框

- 表单：远程主机（默认 `127.0.0.1`）、远程端口、本地端口（0 表示自动分配）。
- 列表：当前连接已建立的隧道，显示 `127.0.0.1:本地端口 → 远程主机:端口` 与「断开」按钮。
- 创建成功后在列表中展示实际分配的本地端口。

## 接口契约

| 通道 | 方向 | 参数 | 返回 |
|---|---|---|---|
| `ssh:upload` | invoke | `SshUploadInput` | `SshUploadResult` |
| `ssh:download` | invoke | `SshDownloadInput` | `SshDownloadResult` |
| `ssh:mkdir` | invoke | `SshMkdirInput` | `SshMkdirResult` |
| `ssh:metricsHistory` | invoke | `SshSessionInput` | `SshMetricsHistory` |
| `ssh:openTunnel` | invoke | `SshTunnelInput` | `SshTunnelInfo` |
| `ssh:closeTunnel` | invoke | `SshTunnelCloseInput` | `void` |
| `ssh:listTunnels` | invoke | 无 | `SshTunnelInfo[]` |

```ts
export interface SshUploadInput { sessionId: string; remoteDir: string }
export interface SshUploadResult { saved: boolean; name?: string; size?: number }

export interface SshDownloadInput { sessionId: string; remotePath: string; name: string }
export interface SshDownloadResult { saved: boolean; path?: string }

export interface SshMkdirInput { sessionId: string; remoteDir: string; name: string }
export interface SshMkdirResult { path: string }

export interface SshTunnelInput {
  connectionId: string
  remoteHost: string
  remotePort: number
  /** 0 表示由系统自动分配 */
  localPort: number
}
export interface SshTunnelInfo {
  id: string
  connectionId: string
  connectionName: string
  remoteHost: string
  remotePort: number
  localPort: number
  createdAt: number
}
export interface SshTunnelCloseInput { id: string }

export interface SshMetrics {
  // 既有字段不变
  netRxBytes: number | null
  netTxBytes: number | null
}

export interface SshMetricsSample {
  at: number
  load1: number | null
  cpuCount: number | null
  memoryUsed: number | null
  memoryTotal: number | null
  diskUsed: number | null
  diskTotal: number | null
  netRxBps: number | null
  netTxBps: number | null
}
export interface SshMetricsHistory { samples: SshMetricsSample[] }
```

- 上传 / 下载取消时返回 `{ saved: false }`，不抛错。
- 路径越界、SFTP 不可用、端口非法返回可读错误。
- 隧道仅绑定 `127.0.0.1`，不监听 `0.0.0.0`。

## 数据模型

- 会话内监控环形缓冲：`SshMetricsSample[]`，上限 120，进程退出即丢失。
- 隧道：进程内 `Map<tunnelId, Tunnel>`，包含 ownerId、SSH Client、net.Server、连接信息。
- 不新增磁盘文件。

## 权限与安全

1. 上传、下载、新建目录、Agent 写文件的最终远程路径必须通过 `realpath` 解析后落在 home 内；越界抛出「路径超出允许范围（仅限 home 目录）」。
2. 新建目录名只允许普通文件名，禁止路径分隔符与 `.` / `..`。
3. 本地端口仅允许 `0` 或 `1024-65535`；远程端口 `1-65535`；远程主机仅允许字母、数字、`.`、`-`、`:`、`_`，禁止控制字符与拼接字符。
4. 隧道服务只监听 `127.0.0.1`；隧道与创建它的窗口绑定，其他窗口不能关闭或查看。
5. Agent `ops_sftp_write`：作用域校验 → home 白名单 → 内容大小限制（256 KB）→ 界面审批 → 写入；拒绝、超时、无界面都不写。
6. 审计：Agent 写文件记录 `ops_sftp_write` 与 `approval`；SFTP 上传下载属于用户主动操作，不写 AI 审计（与终端输入一致）。
7. 应用退出与窗口销毁时释放隧道监听端口与 SSH 连接。
8. 监控采样固定模板，不接受用户命令；采样失败静默跳过，不影响终端。

## 验收标准

- [ ] `npm run typecheck`、`npm test`、`npm run build` 通过。
- [ ] 路径守卫单测覆盖 home 内、home 外、前缀相同目录（如 `/home/a2` vs `/home/a`）、根目录、非法目录名。
- [ ] 端口与主机校验单测覆盖合法与非法输入。
- [ ] 指标解析单测覆盖 `#NET` 汇总与缺失字段。
- [ ] P4-08 上传下载：文件内容一致，列表刷新。
- [ ] P4-09 越界路径上传：拒绝。
- [ ] P4-10 隧道建立与断开：本地端口可连接，断开后端口释放。
- [ ] P4-11 监控：定时刷新，切回 Tab 保留趋势，断线显示为 —。
- [ ] P4-12 Agent 上传审批拒绝：文件不存在，审计 `approval=denied`。
- [ ] 新建目录成功后可在列表中进入。
- [ ] 应用退出后隧道端口不再监听。

## 风险与待定

- 上传同名文件直接覆盖，无二次确认；后续在 011 评估是否需要覆盖确认。
- 下载限制在 home 内，`/var/log` 等目录需先在终端复制到 home；若实际需求强烈，可放宽为只读下载不受限。
- 监控依赖 Linux `/proc`，非 Linux 目标显示空值。
- 隧道断开依赖 SSH 连接关闭事件；网络半开时由 TCP 超时兜底。
- 大文件传输未做限速与进度，界面只有「传输中…」状态。
