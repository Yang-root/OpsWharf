# 005 技术方案

## 分层

| 层 | 文件 | 职责 |
|---|---|---|
| Model | `main/connectors/ssh.connector.ts` | ssh2 连接、shell、SFTP 列表、指标采集、错误映射 |
| Controller | `main/services/ssh.service.ts` | 会话表、归属校验、路径校验、事件推送 |
| Controller | `main/controllers/ssh.controller.ts` | `ssh:*` IPC 注册 |
| View | `renderer/src/components/workspace/SshWorkspace.tsx` | 终端、目录面板、连接状态、指标轮询 |
| View | `renderer/src/components/workspace/SshTerminal.tsx` | xterm 生命周期与自适应 |
| View | `renderer/src/stores/ssh-status.store.ts` | 状态栏共享的会话指标 |

## 依赖

- `ssh2`：SSH 协议与 SFTP 客户端，纯 JS 实现，Electron 主进程可用。
- `@types/ssh2`：类型声明。
- `@xterm/xterm`、`@xterm/addon-fit`：终端与尺寸自适应。

## 关键决策

1. **主进程持有会话**：终端是长连接，不能像 MySQL / Redis 一样一次请求一条连接；会话表在 `ssh.service.ts`，退出时统一释放。
2. **token 先于 sessionId**：握手输出可能早于 `ssh:connect` 返回，渲染层预先生成 token 并订阅，主进程事件带 token，避免丢失首屏输出。
3. **事件定向发送**：会话记录创建者的 `WebContents.id`，只向该窗口发送数据与关闭事件；所有写操作校验归属。
4. **SFTP 失败不阻塞终端**：连接成功后单独尝试 `sftp()`，失败仅把 `sftpAvailable` 置 false。
5. **指标固定模板**：一条 `exec` 命令按分隔符拼接五段固定采集，解析失败字段为 null，界面显示 —。
6. **断线重连由界面触发**：主进程不自动重连，避免网络抖动时反复登录；界面保留 xterm 实例，重连时只替换 sessionId。
7. **目录路径校验在服务层**：SFTP 本身不经过 shell，但仍拒绝注入式字符，为后续可能的命令复用建立边界。
8. **私钥三段存储**：密码沿用旧键；私钥与口令使用 `connectionId:privateKey` / `connectionId:passphrase`，删除连接时一并清理。

## 风险

- `ssh2` 的 keyboard-interactive 认证在部分服务器上必须响应，连接时设置 `tryKeyboard` 并用密码回答提示。
- xterm 在隐藏容器中初始尺寸为 0，需要在 Tab 激活后执行 fit。
- Windows 远端缺少 `/proc`，指标为空；P2 不覆盖。
