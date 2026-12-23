# 111 监控、知识与设置模块验收报告

2026-12-20 · Windows 桌面直连 · 本地验收通过

## 验收结果

| 检查 | 结果 |
|---|---|
| TypeScript 严格检查、Electron Vite 隔离构建 | 通过 |
| 非集成 Vitest | 195 个文件、1,685 项全部通过 |
| 111 专项 | 12 个文件、158 项通过，其中新增 29 项。与全量回归重叠 |
| Electron 隔离桌面 | 9 个页面跳转、任务范围、治理、趋势授权提示、交接待办、偏好写入、旧值冲突拦截通过 |
| 其他 15 组冒烟 | 110、K8s 图谱和计划、项目发布、SSH、Docker 部署、导航、告警追踪、故障分析、飞书、任务进度、编排、巡检计划、部署预览、图形 SFTP 通过 |

第一次全量回归发现旧 Vitest 环境无法解析两个共享模块别名，改用相对路径。第一次桌面走查发现偏好值相同但序列化顺序不同会误报冲突，改成字段级比较。上述结果均为修正后的复验。

## 重点场景

- 取证覆盖空数据、采集失败、含未授权目标的批次、报告和日志摘要过滤。消息仅返回规则和触发证据。历史成功记录不能代替本次通知投递回执。
- 变更覆盖越界、审批拒绝、计划过期、审批期间渠道或文档变化、非法字段、签名与地址隔离、投递失败、交接确认冲突、停用文档隔离、重复版本、知识评测和模型参数校验。
- 交接事项和知识手册使用临时数据目录。外部投递及远程执行使用模拟服务。飞书冒烟在本机验证加密，拦截网络请求。无实际通知发送、生产规则修改或远程主机写入。
- 未执行 `*.integration.test.ts`。真实 SSH 日志与容器监测、集群、飞书投递、模型提供商切换后的实际对话、真实业务数据下的整条跨模块链路仍待联调。

## 主要文件

相对路径以 `apps/desktop` 为起点。完整操作与权限见 [能力矩阵](spec.md)。

- `src/main/ai/mcp/modules/` 的 observability、alerts、operations、knowledge、settings、contract、tools、gateway、module-observability.test、module-bridge.test，另有工具合同快照、cross-module 和 engine。
- `src/main/services/` 中的 alert、feishu、insights、fault、handover-notes、knowledge、knowledge-change、preferences 和 ai-model-settings 服务，另有 knowledge.model、config-lock、handover.controller。
- `src/shared/` 中的 preferences、trend-data 与 ai、desktop、handover、knowledge 契约，`src/preload/index.ts` 负责受限 IPC。
- `src/renderer/src/` 中的 App、ui.store、ai-workspace、module-events、preferences、trend-data、TrendsView、KnowledgeBaseView、HandoverView、FaultView、PreferenceBackup 和 AiModelsSection。
- `scripts/smoke-module-bridge-observability.cjs` 及本阶段规格、计划、任务、索引和架构记录。没有新增依赖。

## 复验命令

从 `apps/desktop` 运行以下 PowerShell 命令。工具合同快照已按新增操作更新，回归时无需更新快照。

```powershell
$cache = Join-Path (Get-Location) 'node_modules/.cache/opswharf-111'
New-Item -ItemType Directory -Force $cache | Out-Null
npm.cmd run typecheck
& .\node_modules\.bin\vitest.cmd run --exclude '**/*.integration.test.ts' --maxWorkers=3
& .\node_modules\.bin\electron-vite.cmd build --outDir "$cache/build"
foreach ($n in @('module-bridge-observability','module-bridge-automation','k8s-graph','project-release','k8s-plan','super-ssh-agent')) {
  node "scripts/smoke-$n.cjs" "$cache/build"
}
node scripts/smoke-deploy-docker.cjs
foreach ($n in @('navigation','alert-trace','fault-analysis','feishu','agent-task-progress','workflow','inspection-plan','deployment-preview','sftp-graphical')) {
  & .\node_modules\.bin\electron.cmd "scripts/smoke-$n.cjs" "$cache/build"
}
git -c core.safecrlf=false diff --check -- src scripts ../../docs/规格验收索引.md ../../docs/架构调整方案.md
```

## 生效与联调

退出旧开发实例，在 `apps/desktop` 运行 `npm.cmd run dev`。进入 AI 助手的 Agent 模式，选中测试连接。可先查看近 14 天趋势，再生成一条有到期时间的交接事项。全局通知、分析清单草稿和设置需要额外勾选模块管理。仅在本地设置页录入 Webhook、签名和 API Key。测试通知会实际发送消息，应使用专用测试群。
