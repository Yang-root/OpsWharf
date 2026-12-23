# 110 资源与自动化模块验收报告

2026-12-20 · Windows 桌面直连模式 · 本地验收通过，真实环境待联调

## 结果

| 检查 | 结果 |
|---|---|
| TypeScript 与 Electron Vite 隔离构建 | 通过 |
| Vitest 非集成回归 | 194 个文件，1,656 项通过 |
| 110 专项脚本 | 15 个文件，166 项通过，含 26 项新增模块测试。专项与上述回归有重叠 |
| 隔离 Electron 桌面 | 任务范围、工具治理、巡检、定时任务、编排、存储策略预填及本地凭据编辑器通过 |
| 其余 12 组冒烟 | 项目发布、K8s 图谱与计划、Docker 部署、SSH、导航、图形 SFTP、告警追踪、部署预览、任务进度、编排与巡检计划均通过 |

## 覆盖内容

- [模块清单](spec.md)列出 11 个模块的 60 项操作。注册表保留原有 103 个工具，追加 5 个通用工具，更新合同快照。
- 核对已有连接与模块管理的独立授权、事件任务限制、敏感参数拦截、工具治理、过期和重复执行。审批期间连接发生变更，或导出文件选择期间目标变化，均须停止原计划。
- 核对定时任务编辑保留并发和重试配置、编排恢复和部署回执约束。异步提交须通过后续记录核验最终结果。遇到无法核验的写入，先在原页面核查，再按模块已有恢复流程处理。
- 测试使用隔离桌面数据、临时文件及模拟服务。未运行 `*.integration.test.ts`，未用真实模型、SSH 主机、数据库、K8s 集群、GPU 或 MinIO 验证外部读写及恢复。

## 执行命令

在 `apps/desktop` 中用 PowerShell 执行。构建产物和本地日志存放在依赖缓存目录。

```powershell
$cache = Join-Path (Get-Location) 'node_modules/.cache/opswharf-110'
New-Item -ItemType Directory -Force $cache | Out-Null
npm.cmd run typecheck
& .\node_modules\.bin\electron-vite.cmd build --outDir "$cache/build"
& .\node_modules\.bin\vitest.cmd run --exclude '**/*.integration.test.ts' --maxWorkers=3
node scripts/smoke-module-bridge-automation.cjs "$cache/build"
foreach ($n in @('project-release','k8s-graph','k8s-plan','super-ssh-agent')) {
  node "scripts/smoke-$n.cjs" "$cache/build"
}
node scripts/smoke-deploy-docker.cjs
foreach ($n in @('navigation','sftp-graphical','alert-trace','deployment-preview','agent-task-progress','workflow','inspection-plan')) {
  & .\node_modules\.bin\electron.cmd "scripts/smoke-$n.cjs" "$cache/build"
}
git -c core.safecrlf=false diff --check -- src scripts ../../docs/规格验收索引.md ../../docs/架构调整方案.md
```

## 主要变更位置

相对路径以 `apps/desktop` 为起点。

- `src/main/ai/mcp/modules/` 中的 contract、tools、gateway、resources、automation、management 和 module-bridge.test 实现操作目录、执行与测试。注册表、工具上下文及合同快照同步更新。
- `src/main/ai/` 中的 engine、task-scope、cross-module、governance.model 和 agent-task/acp-outcome 负责授权、意图路由、审批及结果判定。
- `src/main/controllers/`、`src/main/services/` 和 `src/shared/contracts/` 接入基础设施、专项运维、连接和调度服务的校验、并发控制与任务契约。
- `src/renderer/src/` 中的 TaskScopePicker、AiPanel、AiGovernancePopover、ai-workspace、ui.store、ConnectionTree 和 StorageGovernanceView 负责范围选择、工具展示、页面跳转和策略预填。
- `scripts/smoke-module-bridge-automation.cjs` 运行专项测试及隔离桌面走查。

## 使用与联调

退出旧开发实例，在 `apps/desktop` 下运行 `npm.cmd run dev`。进入 AI 助手的 Agent 模式，在任务范围中勾选连接。新建、导入、本地基础设施和全局管理需另选“模块管理”。新建后重新选择连接。密码和私钥仅通过本地编辑器录入。

建议先用测试连接读取巡检模板和任务记录，再预览并审批一项测试计划，核查运行记录、取消和恢复。生产环境还需验证二次确认。存储策略只预填本次扫描，未启用自动清理。GPU 仅展示现有 Pod 资源和日志线索。远程 Webhook、密钥及复杂配置仍由原页面维护。
