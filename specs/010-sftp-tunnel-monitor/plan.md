# 010 技术方案

## 分层与文件

| 层 | 文件 | 职责 |
|---|---|---|
| Shared | `src/shared/api.ts` | SFTP、隧道、监控类型与 `DesktopApi` 方法 |
| Model | `src/main/connectors/ssh.connector.ts` | 上传/下载/建目录/写文件、隧道用独立连接、网络指标解析 |
| Guard | `src/main/services/ssh-guard.ts` | home 白名单、目录名、端口、远程主机校验 |
| Controller | `src/main/services/ssh.service.ts` | 会话内 SFTP、监控采样与历史、Agent 文件读写 |
| Controller | `src/main/services/tunnel.service.ts` | 隧道创建、关闭、列表、退出清理 |
| Controller | `src/main/controllers/ssh.controller.ts` | 新增 7 个通道 |
| AI | `src/main/ai/mcp/tools.ts` | `ops_ssh_list_dir`、`ops_sftp_write` |
| Main | `src/main/index.ts` | 退出时关闭隧道 |
| Preload | `src/preload/index.ts` | 新增方法 |
| View | `SshWorkspace.tsx` | 上传/下载/建目录、监控与隧道入口 |
| View | `SshMonitor.tsx`（新增） | 趋势面板与 SVG 折线 |
| Test | `ssh-guard.test.ts`、`ssh.connector.test.ts` | 路径/端口/指标解析 |

## 关键决策

1. **白名单在 realpath 之后校验**：符号链接与 `..` 都在解析后判断，前缀比较使用 `home + '/'`，避免 `/home/a2` 绕过 `/home/a`。
2. **写与读分离**：列表浏览不限制，只有产生远程变更或本地落盘的操作走上限校验。
3. **上传/下载使用主进程对话框**：渲染层拿不到本地绝对路径，避免任意文件读写能力暴露给页面。
4. **隧道独立连接**：不复用终端会话，避免终端退出导致隧道中断，也避免 SFTP/终端消息耦合；隧道仍与创建窗口绑定。
5. **隧道只在 127.0.0.1 监听**：避免把本地端口暴露到局域网。
6. **监控采样在主进程**：每会话 5 秒一次、120 点环形缓冲；界面轮询历史，切回 Tab 仍有趋势，不依赖页面计时器。
7. **网络速率主进程换算**：累计字节做差分除以时间间隔，首次采样为 null；负数（计数器重置）归零。
8. **Agent 文件写入使用文本内容而非本地路径**：避免模型诱导读取本机任意文件；内容上限 256 KB，审批展示路径与内容预览。
9. **不引新依赖**：折线图用内联 SVG；传输用 ssh2 `fastPut` / `fastGet`。

## 变更点

- `SshMetrics` 增加 `netRxBytes` / `netTxBytes`，`parseSshMetrics` 同步填充。
- `SshSession` 增加 `samples`、`monitor`、`lastNet`；连接建立即启动采样，关闭时清理。
- `resolveTarget` 改名并导出为 `resolveSshTarget`，返回连接元数据与目标，供隧道服务复用。
- `connectSshClient(target)` 新增，供隧道建立无 shell 连接。
- `ssh-guard.ts` 新增 `assertWithinHome`、`assertMkdirName`、`assertLocalPort`、`assertRemotePort`、`assertRemoteHost`。
- `DesktopApi.ssh` 增加 `upload` / `download` / `mkdir` / `metricsHistory` / `openTunnel` / `closeTunnel` / `listTunnels`。
- `before-quit` 并行停止 AI 与关闭隧道。

## 验证步骤

在 `apps/desktop` 下执行：

```bash
npm run typecheck
npm test
npm run build
```

手工用例 P4-08 至 P4-12：

1. 上传本地文件到 home，内容 `sha256` 或文本比对一致。
2. 尝试上传到 `/etc`、`/tmp`，拒绝。
3. 下载 home 内文件到桌面，内容一致。
4. 新建目录并进入，创建成功。
5. 建立 `13306 → 127.0.0.1:3306` 隧道，本机 `mysql` 客户端可连；断开后 `Test-NetConnection` 失败。
6. 断开 SSH 或退出应用，端口释放。
7. 监控面板出现四条趋势；关闭 SSH 后显示空值。
8. Agent 写 home 下 `tmp/test.sh`，审批拒绝后文件不存在，审计有 denied。

## 风险

- `fastGet/fastPut` 没有进度回调节流，界面仅显示传输中；大文件期间按钮禁用。
- 白名单校验需要一次 `realpath` 往返，失败时按越界或不存在拒绝。
- 隧道端口冲突由 `server.listen` 错误返回，界面提示换端口。
- 监控采样与状态栏轮询叠加会有少量重复读取，CPU 开销可接受。
