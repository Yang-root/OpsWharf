# 092 实施计划

1. 校验：`ssh-guard.ts` 增加 `normalizeRemotePath`、`assertRenameName`、`assertRemoteMode`。
2. 纯操作模块：新增 `main/services/sftp-ops.ts`，不依赖 Electron，实现：
   - `deleteRemotePaths`：lstat 判定符号链接/文件/目录，目录先读子项递归再 rmdir，根目录拒绝，顶层失败计数与明细截断，总条目上限 5000。
   - `statRemotePath`：lstat 读取元数据与符号链接目标。
   - `renameRemotePath`：同目录重命名，目标名已校验。
   - `chmodRemotePath`：调用 chmod。
3. 服务与 IPC：`ssh.service.ts` 增加 `statRemote`、`renameRemote`、`deleteRemote`、`chmodRemote`、`openRemoteFile`（下载到临时目录后 `shell.openPath`），`ssh.controller.ts` 注册 5 个通道，`preload/index.ts` 暴露对应方法。
4. 界面：`SshSftpPanel.tsx` 新增远程右键菜单（含视口边缘避让、点击外部/Esc 关闭）、删除确认/重命名/属性/权限弹窗、中键写入终端、复制路径；行元素改为 `div role="button"` 并保留点击/键盘/双击/拖拽；`SshWorkspace.tsx` 传入终端写入回调并按 shell 规则转义路径。
5. 测试：新增 `sftp-ops.test.ts` 覆盖递归删除、符号链接不跟随、部分失败、属性与符号链接目标、重命名与权限；扩展 `ssh-guard.test.ts` 与 `ssh-sftp-paths.test.ts` 覆盖服务入口与非法输入；更新 `smoke-sftp-graphical.cjs` 在隔离构建中走查右键菜单、复制路径、写入终端、重命名、权限、属性、删除与远程拖拽本地。
6. 归档 092 规格、计划、任务、测试报告并更新架构文档。
