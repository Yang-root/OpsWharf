# 115 Kubernetes 资源图谱验证报告

2026-12-20 在 develop 分支、0665e80 及当前工作区改动上验证。T115-1～8 的本地检查通过。使用模拟 SSH、kubectl 响应、系统加密替身和独立 Electron 用户目录。未连接业务环境，未调用真实模型。

## 使用与实现

1. 重启桌面开发进程后进入「资源图谱」。已有基础设施 K8s 目标与 107 登记的 SSH 集群会出现在快照中。未接入时点击「接入更多集群」，选择可信文件、读取本机 context 或进入 SSH 集群向导。显式选择命名空间、环境、可选区域与写权限，默认只读。移除 SSH 引用会同时删除该目标本地恢复记录，需用户确认，服务器资源保持不变。
2. `main/models/k8s-graph-config.ts` 及 `main/controllers/k8s-graph.controller.ts` 使用窗口绑定的 120 秒一次性票据。仅接收 1 MiB 内的 HTTPS 配置和内嵌凭据，拒绝外部认证程序、文件路径、代理和跳过 TLS 校验。仅将所选 context 交给系统加密存储。执行时使用临时目录和 0600 文件，在正常与异常返回时清理。预检验证版本及节点读取权限。
3. `main/services/k8s-graph-targets.ts`、`k8s-graph.service.ts` 和 `main/connectors/kubectl-runner.ts` 复用参数白名单。每次最多同时查询 3 个集群，缓存 12 秒，同步时合并重复请求。单图展示前 10 个目标，每集群最多展示 300 个节点，每节点最多展示 12 个 Pod，Deployment 和 Service 分别至多 60 项，Warning 至多 40 条。节点与 top 属于集群范围，其他资源限已授权命名空间。CPU、内存取节点百分比的算术平均值，缺失时保留空值。单命令输出上限为本机 4 MiB、SSH 256 KiB，超限显示失败或降级。
4. `shared/contracts/k8s-graph.ts`、`preload/index.ts` 暴露 snapshot、refresh、choose、add、remove。渲染层 `K8sGraphView.tsx` 与 `k8s-graph-data.ts` 使用快照和纯布局逻辑。Pod 指向基础设施筛选或 SSH 日志页，日志按需查询。没有自动后台轮询。
5. `GraphControls.tsx` 与 `ui.store.ts` 将 clusterId、nodeId、observedAt 与精简证据传至基础设施、告警、故障、诊断、趋势、知识和交接班页。可返回原节点，按 SSH 目标预填诊断，手动勾选将图谱证据附到交接班 JSON 或 Markdown。只有连接编号的告警和故障只能关联集群。跨页证据为当前会话引用，未自动创建告警、故障或学习记录。
6. `main/ai/mcp/tools/k8s-graph.tools.ts`、`main/services/k8s-graph-agent.ts` 与注册、治理、审计和任务结果判定接入六个查询和三个写工具。工具总数 87。Copilot 和 SSH Agent 入口只准备草稿。Agent 限用户本轮授权的 SSH 集群，不可借用本机导入配置。扩缩容、镜像更新与恢复均需单独审批，生产二次确认。审批限时 5 分钟，审批后重连并复核引用、UID、资源版本、原值和计划摘要。复用 `infra.kube.ts` 的条件补丁与就绪验证，未确认成功时保留人工核对记录，不自动重试。
7. `main/models/kube.repository.ts` 中字段变更记录最多保留 100 条。恢复只接受该 Deployment 最近一次匹配的字段变更编号及现值。107 的整份清单恢复仍检查原代次和清单摘要，发生字段变更后可能拒绝恢复，需核对现场。就绪检查不覆盖业务入口。

## 执行与结果

在 `apps/desktop` 下执行以下 PowerShell 命令。

```powershell
$cache = Join-Path (Get-Location) 'node_modules/.cache/opswharf-115'
npm.cmd run typecheck
& .\node_modules\.bin\electron-vite.cmd build --outDir "$cache/build"
& .\node_modules\.bin\vitest.cmd run --exclude '**/*.integration.test.ts' --maxWorkers=3
node scripts/smoke-k8s-graph.cjs "$cache/build"
node scripts/smoke-k8s-plan.cjs "$cache/build"
node scripts/smoke-deploy-docker.cjs
foreach ($n in @('navigation','sftp-graphical','alert-trace','deployment-preview','agent-task-progress','workflow','inspection-plan')) {
  & .\node_modules\.bin\electron.cmd "scripts/smoke-$n.cjs" "$cache/build"
}
```

| 检查 | 结果 |
|---|---|
| 类型、隔离构建与旧模拟标识 | 均通过。渲染源码和构建产物未命中旧集群名、默认节点或静态集群常量 |
| 全量非集成 | 190 个文件，1,580 项通过。专项中重复执行的用例不重复计数 |
| B18 采集、纳管 | 夹具检查多集群部分失败、角色缺失、NotReady、节点压力、Pod 采样、事件关联、越界拒绝、指标缺失、缓存到期和临时文件清理 |
| B19 工具和权限 | 115 专项共 36 项通过，包含契约测试。验证只读、授权范围、拒绝、过期、审批后连接或凭据变化、UID 与资源版本漂移、逐次审批、恢复前现值漂移和未知结果不重试 |
| 115 隔离桌面 | 空态、模拟导入、部分失败、刷新、筛选、搜索、缩放复位、节点详情、Copilot 与 Agent 草稿未发送、跨页定位和移除通过 |
| 106 与 107 | 106 的 6 项 Python、120 项 TS 通过。107 的 4 项 Python、53 项 TS 与向导走查通过 |
| 旧功能 | 导航、SFTP、告警追踪、部署预览、Agent 任务进度、工作流和巡检计划七项走查退出码均为 0。107 退出时有 Electron GPU 日志，部署预览包含预期断连错误，断言均通过 |

## 未覆盖和后续确认

- 未运行集成套件。真实系统加密后端、文件选择器、RBAC、metrics-server、不同版本 kubectl、密集画布的手动拖拽和真实模型答复仍需联调。
- Agent 变更使用模拟审批与资源回执验证。真实生产确认弹窗、远程修改与恢复应在隔离测试集群先验证。上线前核对展示上限与目标命名空间。
- 持续学习候选入库留给后续学习模块，当前可以复制证据并在知识库查找。
