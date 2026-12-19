# 093 实施计划

1. `SshSftpPanel.tsx` 新增 `localOpen` 状态（默认 false）与 `LOCAL_OPEN_MIN_WIDTH=760`；计算展示宽度 `displayWidth = localOpen ? Math.max(width, 760) : width`，用于 ResizeHandle、面板样式与拖拽更新。
2. 头部新增「本地目录 / 收起本地」切换按钮；本地栏 `<section>` 仅在 `localOpen` 为真时渲染；更新底部默认提示。
3. `scripts/smoke-sftp-graphical.cjs`：打开 SFTP 后断言本地栏不存在且宽度仍 620px；点击「本地目录」后断言本地栏出现且宽度 760px，再执行原有拖拽/上传/下载/右键走查；末尾点击「收起本地」断言本地栏消失且宽度恢复 620px。
4. 运行类型检查、隔离构建、全量非集成测试与走查，归档 093 报告并更新架构文档。
