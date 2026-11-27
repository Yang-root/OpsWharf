# 005 SSH 工作区

## 背景与目标

P2 第二项。提供可用的 SSH 运维入口：终端交互、只读远程目录浏览、状态栏主机指标，复用 002 的连接树与凭据存储。

## 范围

**做**

- 点击 SSH 连接打开工作区 Tab，同一连接复用
- xterm 终端：交互输入、窗口自适应、复制粘贴、断线后重连且保留终端内容
- 密码与私钥两种认证方式，私钥 / 口令走 safeStorage 加密
- 只读远程目录浏览（SFTP readdir + realpath），可进目录、看文件列表；SFTP 不可用时降级为仅终端
- 状态栏主机指标：负载、内存、磁盘、运行时长，5s 刷新，失败显示 —
- 连接测试支持 SSH

**不做**

- SFTP 上传、下载、删除、重命名、权限修改（P4）
- 端口转发、跳板机、多级跳转（P4）
- 会话录制、命令审计（P3）
- 终端内命令白名单（技术上无法限制交互式 shell，见「权限与安全」）
- Windows 远端指标采集（`/proc` 不存在时指标显示 —）

## 用户故事

1. 作为运维，我想在应用内登录机器执行命令，不想再开一个终端工具。
2. 作为运维，我想在同一个窗口里浏览远端目录，确认日志文件是否存在。
3. 作为运维，我希望窗口底部能直接看到主机负载、内存和磁盘，异常时不要伪装成正常。

## 界面与交互

- 工作区顶部：主机图标、连接名、`交互终端` 徽标、连接状态点、「目录」开关、「断开 / 重连」按钮。
- 终端占满主区域，使用 xterm，暗色主题与全局一致；`Ctrl+Shift+C/V` 复制粘贴由浏览器默认行为与 xterm 处理。
- 右侧目录面板（宽 280px，可开关）：路径输入框、上级、刷新、条目列表（目录优先）；点击目录进入，点击文件无操作（P4 再支持下载）。
- 断线后终端内容保留，顶部出现「连接已断开」提示与「重连」按钮；重连成功后写入分隔提示。
- SFTP 不可用时目录面板显示「SFTP 不可用，仅终端模式」。
- 状态栏：有活跃 SSH 会话时显示 `主机 · 已连接`、负载、内存、磁盘；指标获取失败显示 —。

## 接口契约

| 通道 | 方向 | 参数 | 返回 |
|---|---|---|---|
| `ssh:connect` | invoke | `SshConnectInput` | `SshConnectResult` |
| `ssh:write` | invoke | `{ sessionId, data }` | `void` |
| `ssh:resize` | invoke | `{ sessionId, cols, rows }` | `void` |
| `ssh:disconnect` | invoke | `{ sessionId }` | `void` |
| `ssh:listDir` | invoke | `{ sessionId, path }` | `SshListDirResult` |
| `ssh:metrics` | invoke | `{ sessionId }` | `SshMetrics` |
| `ssh:data` | 主进程 → 渲染 | `{ token, data }` | — |
| `ssh:close` | 主进程 → 渲染 | `{ token, reason }` | — |

```ts
export interface SshConnectInput {
  connectionId: string
  cols: number
  rows: number
  /** 渲染进程生成的订阅标识，避免握手输出早于 connect 返回值而丢失 */
  token: string
}

export interface SshConnectResult {
  sessionId: string
  sftpAvailable: boolean
  homePath: string | null
}

export interface SshDirEntry {
  name: string
  type: 'dir' | 'file' | 'link' | 'other'
  size: number
  modifiedAt: number | null
}

export interface SshListDirResult {
  path: string
  parent: string
  entries: SshDirEntry[]
}

export interface SshMetrics {
  load1: number | null
  load5: number | null
  load15: number | null
  cpuCount: number | null
  memoryUsed: number | null
  memoryTotal: number | null
  diskUsed: number | null
  diskTotal: number | null
  uptimeSeconds: number | null
}
```

事件只发送给创建会话的 WebContents，`token` 用于渲染层过滤；`sessionId` 由主进程生成，写入类操作校验会话归属。

## 数据模型

- 会话只存在于主进程内存：`sessionId → { client, stream, sftp, ownerId, token }`，应用退出即释放。
- 连接凭据：密码存 `secrets.json[connectionId]`；私钥存 `secrets.json[connectionId:privateKey]`；私钥口令存 `secrets.json[connectionId:passphrase]`，均为 safeStorage 密文。
- `ConnectionSummary` 增加 `hasPrivateKey`，仅表示是否存在，不返回内容。
- 工作区状态只在渲染进程内存。

## 权限与安全

1. **终端不是只读能力**：交互式 shell 能执行任意命令，技术上无法白名单化。安全边界由远端操作系统账号权限决定，界面明确标注「交互终端」，不复用「只读」徽标。
2. 目录浏览只调用 SFTP `realpath` / `readdir`，不提供上传、下载、删除、改名、chmod。
3. 主机指标只执行固定模板命令（`/proc/loadavg`、`free -b`、`df -kP /`、`nproc`、`/proc/uptime`），不拼接任何用户输入。
4. 目录路径校验：必须以 `/` 开头、长度 ≤ 1024、不含控制字符与 `;`、`|`、反引号、`$(` 等拼接字符。
5. cols / rows 限制 20–500；sessionId 必须是当前 WebContents 创建的会话。
6. 私钥、口令与密码只在主进程解密使用，IPC 不返回，日志不打印。
7. 错误信息不透出堆栈与凭据。

## 验收标准

- [ ] SSH 连接成功，终端可执行命令并实时回显
- [ ] 窗口缩放后终端行列自适应
- [ ] 断开（如重启 sshd）后内容保留，点击重连可继续使用
- [ ] 目录浏览层级正确，路径输入与上级按钮可用，无权限目录提示可读
- [ ] 目标机未开 sftp subsystem 时提示「仅终端模式」，终端仍可用
- [ ] 状态栏指标 5s 刷新，命令失败显示 —
- [ ] 密码 / 私钥 / 口令在 `secrets.json` 中均为密文，无明文
- [ ] 路径输入包含 `;`、`|`、`$()` 被拒绝
- [ ] `npm run typecheck`、`npm run build` 通过

## 风险与待定

- 远端非 Linux（BusyBox、Windows）指标解析会失败，统一显示 —；后续按平台适配。
- xterm 与全局 Tailwind 样式可能冲突，需要固定容器高度与字体。
- 测试环境需要一台可登录的 SSH 主机；本机未安装 sshd 时只能做连接失败与单元测试，阶段报告需注明。
