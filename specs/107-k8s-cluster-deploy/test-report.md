# 107 Kubernetes 集群与工作负载部署验证

## 2026-12-20 T107-1～6 本地验收

基于工作区改动与 0665e80，仅使用模拟 SSH、替代 kubectl、Python 临时目录、隔离构建与隔离桌面；未连接业务主机或真实集群，未调用真实模型。

### 使用与实现

重启桌面开发进程后，在「基础设施」页展开「Kubernetes · SSH 集群向导」，选择已保存的 SSH 目标：默认只读纳管已有集群（kubectl 或 k3s 来源），或仅在测试环境生成单节点 k3s 计划；在「发布与恢复」预览单个 Deployment YAML 并执行，在「状态与日志」查询资源、事件与日志。Agent 侧提供 9 个 `ops_k8s_*` 工具，系统提示要求仅用授权 SSH、禁止读取 kubeconfig、失败先查询不重放。

1. `connectors/kubectl-runner.ts`：`localKubectl` 与 `sshKubectl` 共用 `assertKubectl` 精确参数白名单。仅允许固定 context/namespace/server/request-timeout、受限查询（固定资源种类、单 Deployment、按 app 标签的 Pod、节点、受限日志、rollout status）、受限 Deployment create/apply（仅 stdin、带 field-manager，可选 server dry-run）与 JSON patch；拒绝 exec、proxy、secrets、`--all-namespaces`、`config view --raw`、delete、空字节、换行与自由参数。stdin 不超过 64 KiB；本机输出上限 4 MiB，SSH 结果截断超过 256 KiB 直接报错；SSH 通过 `/usr/bin/env -u KUBECONFIG` 在目标机运行 `kubectl` 或 `/usr/local/bin/k3s kubectl --kubeconfig=/etc/rancher/k3s/k3s.yaml`。错误按认证、不存在、冲突、超时与通用失败分类，不回传原始 stderr。
2. `models/kube.repository.ts`：集群引用与最近发布记录按连接哈希存入 `userData/kube-targets/<sha256>.json`，经 `safeStorage` 加密后只写密文；Linux 使用 `basic_text` 或加密不可用时拒绝存取，不降级明文；读取时校验 `connectionId`，拒绝跨连接替换；每连接最多保留 60 条发布记录。
3. `services/kube.service.ts`：按连接编号复用部署写锁并解析 SSH 目标与修订。`identify` 校验远端 kubeconfig 指纹（普通文件、属主、0400 或 0600、sha256）与 context（HTTPS，不接受跳过证书校验、exec 插件或 proxy）；之后每次操作复核引用、环境、修订与凭据指纹未漂移。`import` 先做只读快照、再审批、复查后加密保存引用，默认只读；替换已有引用时清空该连接的工作负载记录。k3s 引导要求测试环境、`OPSWHARF_K3S_SHA256` 与预置 `/opt/opswharf/k3s`、独立 root 主机（2 核、2 GiB 可用内存、6443/10250/2379/2380 空闲、未装 kubectl/docker、未纳管），固定脚本 check 后生成 5 分钟单次计划并审批；Ready 后只读纳管 default；失败返回 cleaned/manual 并转人工接管，不删除集群数据。工作负载先生成服务端预检计划，审批前后复核连接、引用、预检结果与有效期，生产环境二次确认，计划一次性消费；结果不明转 `manual_takeover`，禁止重放。
4. `services/kube-workload.ts`：`parseWorkload` 仅接受 32 KiB 内单个 `apps/v1` Deployment（唯一键、显式 namespace 与纳管范围一致、replicas 1～100、标签 app 与名称一致、1～8 个容器、镜像带标签或 sha256 摘要、容器仅含 name/image/ports、禁止挂载服务账号令牌，拒绝 Secret、多文档与额外字段）。先做 server dry-run 并生成差异说明；发布时核对 UID、代次与清单摘要与预检一致，`rollout status` 后再做两次间隔 2 秒的 Pod 数量与就绪核验，超时、异常或漂移转人工。恢复只能针对原 run 记录、上一份清单与当前 UID、代次、specHash 均匹配，并单独审批，防止二次恢复。
5. `services/infra.kube.ts`、`controllers/infra.controller.ts`、`preload/infra.ts`、`shared/infra.ts`、`renderer/src/components/infra/KubeWizard.tsx`、`InfraView.tsx`：本机沿用 060 的 `OPSWHARF_K8S_*` 可信目标与白名单 runner；向导提供「集群接入 / 发布与恢复 / 状态与日志」三标签。`infra:kube` 仅接受白名单动作与字段，审批弹窗对生产环境二次确认，窗口销毁触发取消，审计记录 action、approvalId、planHash、runId 与耗时，不记录清单原文。
6. `ai/mcp/tools/kube.tools.ts`、`registry.ts`、`tools/context.ts`、`governance.model.ts`、`agent-task/acp-outcome.ts`、`cross-module.ts`：新增 9 个工具（`ops_k8s_cluster_plan/create/import`、`ops_k8s_workload_plan/apply/rollback`、`ops_k8s_status/events/logs`），写工具走 `guardedWrite`、治理禁用、任务只读、范围、修订与授权变化校验；`ops_k8s_*` 审计入参固定为空，仅记录计划结果的 planId/planHash；工具总数为 78（Kubernetes 域 9），契约快照同步；系统提示与意图解析纳入只读计划锁定、纳管或发布需审批、失败先查询与恢复需原 runId。
7. `connectors/k3s-init.py`：仅从预置 `/opt/opswharf/k3s` 复制并校验 SHA256，校验 root、systemd、目录属主与权限、磁盘空间及残留服务或二进制；写入固定 systemd 单元（禁用 Traefik 与 ServiceLB，kubeconfig 0600），启用并等待单节点 Ready；失败只清理本次创建的服务与二进制，保留集群数据，返回 manual 或 cleaned。

### 执行记录

工作目录为 `apps/desktop`，构建输出为 `node_modules/.cache/opswharf-107/build` 的绝对路径。

| 命令 | 结果 |
|---|---|
| `node scripts/smoke-k8s-plan.cjs` | 4 项 Python 与 6 个测试文件、53 项 Vitest 通过 |
| `npm.cmd run typecheck` | 通过 |
| `npx electron-vite build --outDir <绝对输出路径>` | 通过，原 incident-topology 同时静态和动态导入的提示仍在 |
| `npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3` | 186 个文件、1,547 项通过 |
| `node scripts/smoke-deploy-docker.cjs` | 6 项 Python 与 10 个文件、120 项通过（106 专项回归） |
| `npx electron scripts/smoke-k8s-plan.cjs <绝对输出路径>` | 退出 0，`PASS 107: isolated desktop wizard, default read-only, plan, apply receipt and status` |
| `electron scripts/smoke-<名称>.cjs <绝对输出路径>` | navigation、sftp-graphical、alert-trace、deployment-preview、agent-task-progress、workflow、inspection-plan 七项均退出 0 |

专项测试明细：

- `services/kube.service.test.ts` 24 项：拒绝越界 kubectl 参数；截断、取消与非零退出不泄漏回执；拒绝不支持清单；越界、私传凭据、任务只读与策略禁用先于 SSH；API 不可达、拒绝审批与只读目标；事件和日志不泄漏敏感行；拒绝跨命名空间与凭据漂移；无提交预检、哈希错配、拒绝、重放与审批中撤权；过期与跨操作并发锁；创建、更新、Pod 异常、独立审批恢复与防二次回滚；rollout 超时转人工且禁止重放；k3s 引导 ready/cleaned/manual；生产与未配置 SHA256 拒绝创建。
- `models/kube.repository.test.ts` 2 项：只落密文并拒绝跨连接替换；系统加密不可用时禁止明文降级。
- `scripts/check-k3s-init.py` 4 项：安装就绪、失败清理、保留外部服务与就绪判定（含多节点拒绝）。
- `smoke-k8s-plan.cjs` 的 Electron 走查经真实向导完成：选择 SSH 目标 → 默认只读（`writable:false`）纳管 → 填入示例并服务端预检 → 核对计划申请执行（校验 `planId`、`planHash` 入参，模拟回执为人工接管）→ 状态查询，断言动作顺序为 `import → workloadPlan → apply → status`。退出时出现 GPU 诊断日志，断言与退出码均正常。

### 未覆盖项与边界

- 未连接真实 SSH 主机、真实 Kubernetes 集群或真实 k3s；`k3s-init.py` 仅用 Python 临时目录与替代调用验证，未在真实 systemd、内核、SELinux 或磁盘上执行。`/opt/opswharf/k3s` 与 `OPSWHARF_K3S_SHA256` 需人工预置可信材料。
- 本机模式沿用 060 的已配置 K8s 目标与 `localKubectl` 白名单。另用本机 kubectl 和隔离的虚构 kubeconfig 验证了 context 字段提取，未连接真实 API Server。桌面未安装 kubectl 时使用 SSH 目标模式。
- 仅支持单个受限 Deployment 与单节点 k3s；不支持创建 Service/Ingress 等其他资源，不支持 env、resources、探针、Secret，不支持多节点、Helm、跨集群编排、任意命令与集群图谱（115 范围）。事件与日志摘要、最近 5 条发布编号仅关联集群记录与审计，不接入 106 部署历史或发布中心报告。
- 向导 Electron 走查只覆盖纳管、预检、执行（回执为人工接管）与状态查询主路径；k3s 创建、恢复、事件/日志、审批拒绝、生产二次确认、取消与锁冲突仅由单测覆盖。
- 系统审批对话框在单测中模拟，未自动点击验证真实弹窗的键盘、焦点与生产二次确认文案。
- 写锁仅在同一桌面进程内按连接编号互斥，无法阻止其他桌面进程或人工同时操作；SSH 断开不能保证远端命令已停止。
- 真实 k3s 安装耗时受主机与网络影响，脚本等待 24 次 × 3 秒；防火墙、代理与镜像拉取未验证，不据此宣称生产可用。

### 人工确认与回退

- 实机验收宜使用可重建的隔离测试虚机：先验证只读纳管、越界与拒绝路径，再验证 k3s 引导（预置材料与 SHA256）、发布、Pod 异常转人工、恢复与二次恢复拒绝；不连接业务集群。
- 回退时停用基础设施页向导、`infra:kube` 处理与新 Agent 工具注册。保留 `kube-targets` 中的加密引用和恢复记录，既有 `infra:read/act`、106 Docker 部署与发布链路仍可使用。

实现对照了 [kubectl create](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_create/)、[kubectl apply](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_apply/) 和 [rollout status](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_rollout/kubectl_rollout_status/) 的参数说明。k3s 的预置二进制方案未预置镜像包，离线环境还需核对 [K3s 离线安装要求](https://docs.k3s.io/installation/airgap)。

主进程与 preload 有改动，需重启 `npm run dev` 生效。
