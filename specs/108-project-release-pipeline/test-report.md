# 108 项目发布流水线验证报告

2026-12-20 在 develop 分支、0665e80 和当前工作区改动上完成本地验收。使用测试替身、模拟时钟及独立 Electron 用户目录。没有连接生产或测试主机，没有向实际集群或镜像仓库写入，也没有调用外部模型。

## 使用方式

重启桌面开发进程，进入「发布中心」，展开「项目上线流水线」。明确选择已保存的 Compose 应用或可写 K8s 目标。Compose 填写镜像 tag，集群先「读取工作负载」再选择 Deployment 与容器，填写带版本的完整镜像。生产发布需要对应工单、目标名称和主进程确认。生成计划后核对变更、预检、观察时长、恢复策略和过期时间。

「上线记录」中可以查看原始结论、步骤证据和编号。成功记录可以只读复验现场，结果与原结论分开。存在可用上一版本时可重新预检并审批恢复。旧应用发布、晋升、灰度、批量发布和 Webhook 仍使用原入口。

## 改动与边界

- `shared/contracts/project-release.ts`、`main/services/project-release.model.ts`、`project-release.service.ts` 定义 ProjectSpec、步骤依赖、目标锁、单次计划与报告。计划绑定目标编号、环境、连接修订、运行来源、制品、预检与恢复信息。主进程独占执行参数，过期、重放、跨窗口、配置变化、范围变化、冻结和工单失效都会阻止执行。
- `project-compose.ts`、`release.service.ts`、`release.artifact.ts`、`release.precheck.ts`、`release.observation.ts` 复用已保存的 SSH 发布应用和部署记录。预检要求申请的 tag 出现在解析后的镜像中。配置了仓库拉取时，项目预检只检查已存在制品，拉取推迟到审批后。预检为人工或阻断时不能直接上线。新路径要求持续运行服务、健康检查、整个观察窗口和配置的日志及 HTTP 门禁通过。应用未启用观察时采用 60 秒窗口、10 秒间隔。按全窗口判定，历史仅保留最近 60 次采样。沿用最多五个容器的日志检查上限，开启关键字且无法完整覆盖时转人工。
- 仅在应用启用自动回滚、计划已展示可恢复的前一成功版本、审批覆盖恢复且失败得到确认时尝试一次恢复。恢复前核对本次部署仍为最新、归档内容与原目标一致，恢复后重新完成健康和观察检查。恢复成功仍记为发布失败已恢复。连接中断、记录缺失、证据不足或恢复失败进入人工接管。人工恢复另行审批，沿用故障恢复工单例外和冻结规则。
- `project-kube.ts`、`infra.kube.ts`、`k8s-graph-targets.ts` 支持本机 kubectl 和 107 的 SSH 集群。生产工单绑定目标、命名空间、Deployment、UID、容器及镜像。写操作只允许单容器镜像条件补丁，观察 60 秒，检查 UID、代次、镜像、期望与就绪副本。失败需人工核对，恢复需要原记录与现值匹配。此路径未验证业务 HTTP 入口。首次创建工作负载仍使用 107。
- `main/models/project-release.repository.ts` 串行保存最近 200 条及仍在运行的记录，未完成记录在重启后标为人工接管。项目历史不保存 Compose 正文、环境变量值、凭据或日志原文。Compose 通过 projectRunId、releaseId 和 deployId 关联旧发布中心。集群记录保存代次与工单关联。
- `main/controllers/project-release.controller.ts`、共享桌面契约、preload 与 `renderer/src/components/releases/ProjectPipeline.tsx` 提供目标、容器、工单、计划、执行、历史、复验与回滚入口。复验通过 106 检查 Compose 常驻服务，或核对 Deployment 当前代次与镜像。Compose 复验不重复执行原 HTTP 观察，也不证明镜像摘要未变。
- `main/ai/mcp/tools/project.tools.ts` 与注册、治理、意图、审计和结果判定加入 `ops_project_release_plan`、`ops_project_release_execute`、`ops_project_release_verify`、`ops_project_release_rollback`。Agent 仅访问本轮授权的 SSH 连接，保留原 9 个发布工具，总数 91。

## 执行记录

在 `apps/desktop` 下执行以下 PowerShell 命令。

```powershell
$cache = Join-Path (Get-Location) 'node_modules/.cache/opswharf-108'
npm.cmd run typecheck
& .\node_modules\.bin\electron-vite.cmd build --outDir "$cache/build"
& .\node_modules\.bin\vitest.cmd run --exclude '**/*.integration.test.ts' --maxWorkers=3
node scripts/smoke-project-release.cjs "$cache/build"
node scripts/smoke-k8s-graph.cjs "$cache/build"
node scripts/smoke-k8s-plan.cjs "$cache/build"
node scripts/smoke-deploy-docker.cjs
foreach ($n in @('navigation','sftp-graphical','alert-trace','deployment-preview','agent-task-progress','workflow','inspection-plan')) {
  & .\node_modules\.bin\electron.cmd "scripts/smoke-$n.cjs" "$cache/build"
}
```

| 检查 | 结果 |
|---|---|
| 类型检查和隔离构建 | 通过 |
| 非集成全量 | 191 个文件，1,598 项通过。复验工具说明变化后更新对应契约快照，重新执行全量通过 |
| 108 专项 | 7 个文件，78 项通过。包括 18 项新增流水线测试，覆盖发布、观察、权限、哈希、时效、锁、冻结、工单、镜像漂移、断连、恢复与复验 |
| 108 隔离桌面 | 同名项目显式选择目标和生产工单、名称确认、历史、恢复预览与再次确认通过 |
| 106、107、115 | 分别通过 120、53、36 项 TS 测试。106、107 的 Python 检查分别通过 6、4 项。107、115 的隔离桌面通过 |
| 其他走查 | 导航、SFTP、告警追踪、部署预览、任务进度、工作流、巡检计划全部返回 0。部署预览包含预期的断连场景，107 退出时有 GPU 提示，未影响断言 |

专项与全量测试有重叠，未相加计数。

## 仍需联调

未执行真实集成套件。请在独立测试目标核对主进程审批弹窗、SSH 凭据、仓库拉取、Compose 探针和 K8s 副本变化，确认实际观察阈值及回滚制品可用。首期不执行数据库迁移或制品构建。本机路径使用 kubectl，Compose 继续使用已保存的 SSH 连接。
