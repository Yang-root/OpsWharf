# 114 治理、可观测性与完整回归验收报告

2026-12-21 · Windows 桌面直连模式 · 本地验收通过

## 结果

| 检查 | 实测 |
|---|---|
| npm typecheck、Electron Vite 隔离构建 | 通过 |
| 全量非集成 Vitest | 198 个测试文件，1,749 项通过 |
| 114 专项 | 7 个测试文件，57 项通过，与全量重叠。隔离桌面通过真实 IPC 验证 35 个开关、告警、凭据替换、会话导出和脱敏 |
| 桌面及相关冒烟 | scripts 下 26 个 smoke-*.cjs 主入口全部通过，含 114 专项。脚本中的 Vitest 有重叠，不重复累计 |
| 权限矩阵 | 115 个工具，80 个非写工具、35 个写工具。注册清单与治理目录逐项相等。逐工具禁止时无审批、无提交，每次拒绝只记一条审计 |
| 模块能力核对 | 20 个页面、98 个唯一操作。36 项只读、62 项审批路径。读和变更入口互斥检查通过 |
| 代码检查 | git diff --check 通过 |

首轮回归发现部署锁也用于核对和预检，较低的频率限制会误拦项目发布。已改为每分钟 120 次外层申请，加上 4 目标并发限制与同目标互斥，并单测受理上限、释放和嵌套复用。审批期间取消或切换授权会停止写入，原有取消、学习手册和发布测试已复跑通过。

## B1 至 B17 对应证据

以下结论限本机自动化、隔离桌面、回环服务和模拟连接器。真实环境边界见文末。操作步骤见 [运维手册](operations.md)。

| 条目 | 覆盖内容 | 回归证据 |
|---|---|---|
| B1 | 任务计划、步骤、折叠与进度 | agent-task-progress、任务 UI 测试 |
| B2 | 决策、证据、反思、重规划与预算 | [104](../104-agent-task-react-ui/test-report.md)、agent-task/runtime.test.ts |
| B3 | 审批前阻断、计划哈希变化、拒绝和审批后策略复核 | agent-task.service、deployment-governance、docker-tool、project-release |
| B4 | 直连 SSH、跨目标范围、凭据隔离 | task-scope、super-ssh-agent、load-balancing |
| B5 | 重启中断恢复、未知结果不重放 | agent-task.repository、agent-task.service、agent-task-progress |
| B6 | 环境和 Docker 部署、健康检查及恢复 | [106](../106-ssh-deployment-docker/test-report.md)、deploy-docker、deployment-preview |
| B7 | 集群纳管、工作负载、就绪和受控恢复 | [107](../107-k8s-cluster-deploy/test-report.md)、k8s-plan |
| B8 | 发布验证、观察和恢复 | [108](../108-project-release-pipeline/test-report.md)、project-release |
| B9 | 禁用、拒绝、作用域、审计和凭据 | task-restriction、deployment-governance、connection-consistency、audit-format |
| B10 | 取消、超时、未知副作用和人工接管 | deployment-executor、script-tool、load-balancer、agent-task.service |
| B11 | SQL、Redis、MongoDB、Copilot、SSH、SFTP、巡检、发布和编排 | 非集成全量、navigation、sftp-graphical、inspection-plan、inspection-node、workflow 及事件系列走查 |
| B12 | SSH 证据、日志、服务和脚本 | [109](../109-super-ssh-agent-core/test-report.md)、super-ssh-agent |
| B13 | 受控文件变更、越界拒绝和恢复 | super-ssh-agent、script-tool、recovery-guard |
| B14 | 页面能力、审批、回执和深链 | module-bridge-automation、module-bridge-observability |
| B15 | 共享业务入口和目录唯一性 | 下表及 deployment-governance.test.ts |
| B16 | 复盘、候选审核、评测、复用与撤回 | [112](../112-agent-learning-loop/test-report.md)、learning-loop |
| B17 | 代理、集群、后端摘除、健康验证与回退 | [113](../113-cluster-load-balancing/test-report.md)、load-balancing |

额外回归 B18、B19 使用 [115](../115-k8s-resource-graph/test-report.md) 的 k8s-graph 走查。

## 共享服务核对

按页面核对模块适配器引用的既有服务、模型、仓储或共享计算函数，20/20 个页面均有复用路径。此口径按页面计数，未把本地草稿、参数映射、展示过滤或只读仓储访问算成独立服务。具体操作见 [110 资源与自动化](../110-agent-module-bridge-automation/spec.md) 和 [111 监控、知识与设置](../111-agent-module-bridge-observability/spec.md)。

| 模块适配器 | 页面及既有能力 |
|---|---|
| resources | 连接、基础设施、存储、资源依赖、拓扑沿用 connection、infra、storage-governance、insights 和 incident-topology |
| automation | 巡检、定时任务、手册、编排沿用 inspection、scheduler、runbook 和 workflow |
| management | 专项、发布沿用 maintenance 和 release。Webhook 预览只读原仓储，避免触发令牌补发 |
| observability | 图谱、趋势、运维分析、诊断沿用 dashboard、trend-data、insights 和诊断目录 |
| alerts、operations | 告警、故障、交接沿用 alert、fault 和 handover-notes |
| knowledge、settings | 知识与设置沿用 knowledge-change、preferences 和 ai-model-settings |

本阶段复用现有 JSONL 审计、CSV 导出、系统加密仓储、连接修订、Agent 会话和部署锁。没有另建凭据库、任务队列、告警渠道或第二套模块业务状态。

## 改动范围

相对 apps/desktop。

- src/shared/contracts 下 write-tools、ai、desktop 和 connections，src/preload/index.ts，src/main/controllers/ai.controller.ts。
- src/main/ai 下 governance.model、governance-overview、audit-format、audit-export、engine、mcp/registry、mcp/tools/context 和 deployment.tools。
- src/main/models/connection.repository.ts，src/main/services 下 connection.service、operation-limits、agent-task.service、deployment-lock 和 deployment-plan.service。
- src/renderer/src 下 AiGovernancePopover、AiAuditDialog、ai-timeline 和 ConnectionDialog。
- deployment-governance、connection-consistency、registry 和 audit-format 测试，scripts/smoke-deployment-governance.cjs 及 114 规格和文档。

## 复验命令

在 apps/desktop 使用 PowerShell。各脚本退出码均为 0。

```powershell
$cache = Join-Path (Get-Location) 'node_modules/.cache/opswharf-114'
New-Item -ItemType Directory -Force $cache | Out-Null
npm.cmd run typecheck
& .\node_modules\.bin\electron-vite.cmd build --outDir "$cache/build"
& .\node_modules\.bin\vitest.cmd run --exclude '**/*.integration.test.ts' --maxWorkers=3
foreach ($n in @('deployment-governance','module-bridge-observability','module-bridge-automation','k8s-graph','project-release','k8s-plan','super-ssh-agent','learning-loop','load-balancing','inspection-node')) {
  node "scripts/smoke-$n.cjs" "$cache/build"
  if ($LASTEXITCODE) { throw $n }
}
node scripts/smoke-deploy-docker.cjs
foreach ($n in @('navigation','agent-task-progress','workflow','inspection-plan','alert-trace','fault-analysis','feishu','deployment-preview','sftp-graphical','host-group','icons','incident-analysis-evidence','incident-analysis','incidents','recovery-guard')) {
  & .\node_modules\.bin\electron.cmd "scripts/smoke-$n.cjs" "$cache/build"
  if ($LASTEXITCODE) { throw $n }
}
```

## 未覆盖项与生效方式

- 未运行 *.integration.test.ts、真实模型、远程 SSH、真实数据库、生产部署、Kubernetes 控制器或代理的长连接压测。没有修改用户连接、远端凭据或旧会话。拓扑 B 和阶段 100 未开发。
- Electron 在连接凭据专项中提示现有 safeStorage 同步加密接口已弃用。临时目录中的加密与轮换通过，后续需验证历史凭据兼容后迁移。轮换只替换本机连接凭据。
- 阈值与并发限制为本期默认值，告警只在本机展示。审计文件尾部超限或有坏行会提示统计不完整。多桌面实例没有分布式互斥。
- 主进程和 preload 已修改。退出旧开发实例后，从 apps/desktop 重新运行 npm.cmd run dev。联调前先在测试环境按手册验证一次审批、拒绝、恢复、轮换和取消。
