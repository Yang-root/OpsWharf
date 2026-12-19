# 092 SFTP 右键操作与远端拖拽本地

2026-12-18 · 根据用户提供的 MobaXterm SFTP 菜单截图与「云端文件能拖到本地」要求实施。

## 背景与目标

090/091 的双栏 SFTP 已支持浏览与双向拖拽，但远程文件缺少右键操作。目标是在远程栏补齐 MobaXterm 风格右键菜单：Open、Download、Delete、Rename、Copy file path、Copy file path to terminal（中键）、Properties、Permissions；并确保远程文件可稳定拖到本地栏或本地文件夹完成下载。

## 范围

做：

- 远程条目右键菜单，菜单项与截图一致；支持多选批量下载、删除、复制路径、写入终端，单文件操作用于 Open、Rename、Properties、Permissions。
- Open：目录进入；普通文件下载到临时目录后调用系统默认程序打开，不执行远程内容。
- Download：下载所选到本地当前目录，复用现有传输入队、进度与刷新。
- Delete：二次确认后递归删除远程文件/目录（符号链接仅删除链接本身），单路径失败不中断其余项，根目录 `/` 禁止删除。
- Rename：弹窗输入新名称，仅允许合法文件名，同目录重命名并刷新。
- Copy file path：复制完整远程路径到剪贴板（多选换行分隔）。
- Copy file path to terminal：将路径按 POSIX 单引号转义写入当前终端输入，不追加回车执行；支持中键点击条目标触发。
- Properties：读取 lstat 元数据展示路径、类型、大小、修改/访问时间、权限、uid/gid 与符号链接目标。
- Permissions：展示所有者/用户组/其他读写执行勾选与八进制权限，保存调用 SFTP chmod，支持 0-7777。
- 拖拽：本地与远程条目改用 div role=button 行，保证真实 Chromium 拖拽启动；远程条目标拖到本地空白区域或本地文件夹行即下载到对应目录，继续支持多选拖动与悬停高亮。
- 远程路径不再限制 home；所有操作仍校验路径语法、名称、权限值与会话归属。右键菜单与弹窗仅界面操作，不注册 Agent/MCP 工具。

不做：

- 不实现远程编辑保存、移动/复制到其他目录、压缩解压、上传覆盖确认或断点续传。
- 不实现从远程栏拖出到 Windows 资源管理器/桌面（系统级拖出）；拖到本地栏或本地文件夹行即落地到本地目录。
- 不实现本地栏右键菜单与权限修改。

## 接口契约

在 `shared/api.ts` 与 preload 白名单新增：

- `ssh:statRemote`：`{ sessionId, remotePath }` → `{ path, name, type, size, modifiedAt, accessedAt, mode, uid, gid, isSymbolicLink, linkTarget }`。
- `ssh:renameRemote`：`{ sessionId, remotePath, newName }` → `{ path }`。
- `ssh:deleteRemote`：`{ sessionId, remotePaths: string[] }` → `{ deleted, failed, errors: SshTransferIssue[] }`；顶层路径最多 50 个，错误明细最多 20 条。
- `ssh:chmodRemote`：`{ sessionId, remotePath, mode: number }` → `{ path, mode }`；mode 仅允许 0-7777 整数。
- `ssh:openRemoteFile`：`{ sessionId, remotePath }` → `{ path: string }`（本地临时文件路径）；目录拒绝。
- 所有接口复用会话归属校验；路径先经 `assertRemotePath` 与词法归一化，根目录 `/` 拒绝删除/重命名/改权限；重命名名称经 `assertRenameName`。

## 验收标准

| 编号 | 验收条件 |
|---|---|
| A1 | 远程条目右键菜单包含 8 项，禁用态与多选行为正确；中键点击写入终端 |
| A2 | Open/Download/Delete/Rename/Copy path/Properties/Permissions 均可用，失败有可读提示，操作后刷新目录 |
| A3 | 远程条目可拖到本地空白区与本地文件夹行，落到对应本地目录并刷新；本地/远程拖拽在真实行元素上生效 |
| A4 | 根目录、非法路径、非法名称、非法权限与越权会话均被拒绝 |
| A5 | 类型检查、隔离构建、全量非集成测试、单元测试与 Electron 走查通过 |
