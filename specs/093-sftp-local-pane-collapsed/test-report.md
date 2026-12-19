# 093 SFTP 本地目录默认隐藏验收

2026-12-18 · [规格](spec.md) · [实施计划](plan.md)

## 结果

- SFTP 面板打开时本地目录栏默认不渲染，仅显示远程栏；每次重新打开面板均从隐藏状态开始。
- 顶部新增「本地目录 / 收起本地」按钮（`aria-pressed` 同步状态）；点击展开本地栏时窄面板自动扩宽至至少 760px，收起后恢复原宽度。
- 本地路径仍后台加载，隐藏时下载所选/归档下载仍落到本地默认目录；上传、右键操作与远程浏览不受影响。
- 展开后可继续本地/远程双向拖拽、远程拖到本地文件夹行下载；底部默认提示更新为「点击『本地目录』显示本机文件 · 拖拽或上传即可在远端与本地间传输」。
- 不新增 IPC、依赖或持久化字段；面板宽度仍按原有 `opswharf.sftpWidth` 持久化。

## 隔离验证

在 apps/desktop 中使用本地依赖，构建输出为 node_modules/.cache/opswharf-090-check/build。

| 检查 | 结果 |
|---|---|
| npm run typecheck | 通过 |
| npx electron-vite build --outDir 隔离目录 | 通过 |
| npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3 | 165 个文件，1,358 项全部通过 |
| smoke-sftp-graphical | 通过：默认隐藏本地栏且宽度 620px，点击本地目录展开至 760px 并完成原拖拽/上传/下载/右键走查，收起后隐藏并恢复 620px |
