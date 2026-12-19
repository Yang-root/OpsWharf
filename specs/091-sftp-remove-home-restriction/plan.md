# 091 实施计划

1. `main/services/ssh.service.ts`：将 `resolveWithinHome` 替换为 `resolveRemotePath`（`requireSftp` + `assertRemotePath` + `resolveSftpPath`），移除旧 `requireHome`；`upload`、`download`、`mkdir`、`sftpUpload`、`sftpDownload` 改用新解析函数，并删除 `upload`、`mkdir` 中的 `assertWithinHome` 调用。
2. `writeConnectionFile` 与 `assertWithinHome` 保留，确保 Agent 写文件工具策略不变。
3. `renderer/.../SshSftpPanel.tsx`：更新底部提示文案与远程路径占位符。
4. 测试：新增 `ssh-sftp-paths.test.ts`，用模拟 SFTP 验证 `/opt` 上传、下载、新建目录成功，路径语法拦截仍生效，Agent 写文件仍拒绝 home 外路径；运行类型检查、隔离构建、全量非集成测试与 `smoke-sftp-graphical`。
5. 文档：新增 091 规格、计划、验收清单与测试报告，更新 `docs/架构调整方案.md`。
