# P2 SSH 阶段测试报告

> 关联：[005 SSH 工作区](./spec.md)
> 状态：自动与集成测试通过，UI 手工用例待验收

## 环境

- 系统：Windows
- 测试目标：Docker 容器 `lscr.io/linuxserver/openssh-server:latest`
  - 地址：`127.0.0.1:2222`
  - 账号：`ops` / `ops_test_pwd`
  - 启动命令：`docker run -d --name ops-ssh-test -e PUID=1000 -e PGID=1000 -e USER_NAME=ops -e USER_PASSWORD=ops_test_pwd -e PASSWORD_ACCESS=true -e SUDO_ACCESS=false -p 2222:2222 lscr.io/linuxserver/openssh-server:latest`
- 应用：本地构建（`apps/desktop`）

## 自动检查结果

| 检查项 | 命令 | 结果 |
|---|---|---|
| 路径 / 尺寸 / Token 校验单测 | `npm test` | 8 通过 |
| 指标解析与错误映射单测 | `npm test` | 4 通过 |
| SSH 集成测试 | `OPS_TEST_SSH=1 npm test` | 5 通过 |
| 类型检查 | `npm run typecheck` | 通过 |
| 构建 | `npm run build` | 通过 |
| 启动冒烟 | `npm run start` | 窗口启动，无 renderer JS 报错 |

## 用例覆盖

| 编号 | 用例 | 结果 | 说明 |
|---|---|---|---|
| P2-05 | SSH 连接与命令往返 | 通过 | 集成测试执行 `echo ops-ssh-ok` 并收到回显；交互 UI 待手工确认 |
| P2-06 | 断线重连 | 待手工 | xterm 内容保留与「重连」按钮需在界面验证 |
| P2-07 | 远程目录浏览 | 通过 | SFTP `realpath` + `readdir`，集成测试确认根目录含 `etc` |
| P2-08 | 状态栏主机指标 | 部分通过 | 真实容器采集到 CPU、内存、磁盘、运行时长；5s 刷新待 UI 确认 |
| P2-09 | 命令注入尝试 | 通过 | 路径含 `;`、`\|`、`$()` 被拒绝；终端为交互 shell，不适用白名单 |
| P2-10 | 私钥与密码存储 | 代码验证 | 密码 / 私钥 / 口令分别以 safeStorage 密文存 `secrets.json`，需人工确认无明文 |
| P2-11 | 未开 sftp subsystem | 部分通过 | `sftp = null` 时返回「SFTP 不可用，仅终端模式」；真实关闭 subsystem 的目标机待手工 |

## 待执行（UI 手工）

1. 新建 SSH 连接（127.0.0.1 / 2222 / ops / ops_test_pwd）→ 测试连接 → 保存 → 打开。
2. 终端执行 `ls -la`、`top -n 1`，确认实时回显、窗口缩放后自适应。
3. `docker restart ops-ssh-test` 后确认终端内容保留，点击「重连」可继续执行命令。
4. 打开「目录」，进入 `/var/log`，确认层级与文件大小；输入 `/root` 确认权限提示。
5. 确认状态栏显示负载 / 内存 / 磁盘，并在 5s 内变化。
6. 检查 `%APPDATA%\ops-agent-desktop\secrets.json`，确认密码与私钥均为密文。

## 缺陷

无。

## 结论

代码层与真实 sshd 的自动、集成测试通过。UI 手工用例完成后，005 闭环。
