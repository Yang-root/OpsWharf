# 090 实施计划

## 技术方案

1. 共享契约：在 `shared/api.ts` 增加本地目录条目、文件选择、传输入参/结果/进度事件类型，并在 `DesktopApi` 增补对应方法；`preload/index.ts` 通过白名单 `invoke` 暴露，`app.pathForFile` 封装 `webUtils.getPathForFile`，订阅 `ssh:sftpTransfer` 事件。
2. 参数校验：在 `main/services/ssh-guard.ts` 增加 `assertLocalPath`、`assertTransferId`、`assertSafeEntryName`，复用既有 `assertRemotePath` 与 `assertWithinHome`。
3. 本地目录模块：新增 `main/services/sftp-local.ts`，只依赖 Node 文件系统，提供 home 解析、本地目录解析与受限列表（1000 项、目录优先排序、条目类型与元数据容错），供服务层与单元测试复用。
4. 递归传输模块：新增 `main/services/sftp-transfer.ts`，不依赖 Electron，实现：
   - 上传：先遍历本地树规划文件/目录/跳过项并限制 2000 文件，再创建远端目录、逐文件 `fastPut`（`step` 回调进度），单文件失败记录后继续。
   - 下载：按服务层已解析的远程路径递归遍历 `readdir`，跳过符号链接与特殊项，创建本地目录后逐文件 `fastGet`，名称安全校验后拼接本地路径。
   - 目录已存在时 `stat` 判定后跳过创建错误，实现合并上传/下载；同名文件由 `fastPut`/`fastGet` 覆盖。
5. 服务与 IPC：`ssh.service.ts` 增加 `listLocalDir`、`pickLocalFiles`、`sftpUpload`、`sftpDownload`，复用会话归属校验、home 路径解析、每会话单传输互斥；进度事件按 120ms 节流并由发送方窗口接收；`ssh.controller.ts` 注册四个新通道。
6. 界面：
   - 新增 `renderer/src/components/workspace/SshSftpPanel.tsx`，管理本地/远程双栏状态、路径导航、选择、拖拽载荷与命中目标、传输队列（串行执行、进度事件合并、最近 5 条任务、错误明细）和面板宽度拖动持久化。
   - 拖拽使用自定义 MIME `application/x-opswharf-sftp` 传递来源与路径；系统文件通过 `dataTransfer.files` 与 `app.pathForFile` 解析；悬停文件夹行或空白区域高亮并确定目标目录。
   - 精简 `SshWorkspace.tsx`，移除原 SFTP 状态与处理函数，仅保留连接/监控/隧道逻辑并挂载新面板；按钮文案改为「SFTP」。
7. 测试：
   - 单元测试覆盖校验函数、本地目录列表（临时目录、排序、截断标记）、递归上传下载（内存映射的模拟 SFTP 与临时目录：多文件、目录递归、跳过符号链接、部分失败、进度、上限）。
   - 新增 `scripts/smoke-sftp-graphical.cjs`，在隔离用户目录中通过 IPC 覆盖模拟双栏与传输，走查面板打开、双栏展示、双向拖拽、文件夹行定向拖放、工具条上传、传输任务进度与结果。
   - 执行类型检查、隔离构建、非集成全量测试、定向测试与走查，记录 `test-report.md`，并在架构文档补充 090 阶段说明。

## 目录影响

- 新增：`main/services/sftp-local.ts`、`main/services/sftp-transfer.ts`、`sftp-local.test.ts`、`sftp-transfer.test.ts`、`renderer/.../SshSftpPanel.tsx`、`scripts/smoke-sftp-graphical.cjs`、`specs/090-sftp-graphical-drag-drop/*`。
- 修改：`shared/api.ts`、`preload/index.ts`、`main/controllers/ssh.controller.ts`、`main/services/ssh.service.ts`、`main/services/ssh-guard.ts`、`ssh-guard.test.ts`、`renderer/.../SshWorkspace.tsx`、`docs/架构调整方案.md`。
- 不新增第三方依赖。

## 风险与取舍

- 拖拽载荷在 `dragover` 阶段不可读取自定义数据，只能按类型放行，在 `drop` 阶段再校验来源；错误方向静默忽略，避免误触发传输。
- 前端按队列串行执行传输，主进程仍以每会话锁兜底，防止绕过 UI 并发调用。
- 远端目录遍历逐层 `readdir` 逐个文件顺序传输，吞吐低于并发分块方案，但错误归因、进度与内存占用可控。
- 远端文件名可能与本地系统不兼容（如 Windows 保留名），下载时由本地文件系统报错并计入失败明细，不中断其余文件。
- 本地列表对每项执行 `lstat` 获取大小与时间，超大目录受 1000 项上限约束，避免界面阻塞。
