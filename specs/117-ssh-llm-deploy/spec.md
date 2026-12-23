# 117 SSH Agent 部署大模型（117-ssh-llm-deploy）

> 状态：阶段一规格编写完成，待「灯塔」评审  
> 关联规格：[059 多模型提供商接入](../059-multi-model-providers/spec.md)、[106 SSH 直连环境与 Docker 部署](../106-ssh-deployment-docker/spec.md)、[109 超级 SSH 智能体通用任务能力](../109-super-ssh-agent-core/spec.md)、[114 治理、可观测性与完整回归](../114-deployment-governance/spec.md)、[116 自适应输出与受控交付](../116-ai-adaptive-response/spec.md)

## 1. 背景与目标

OpsWharf 已具备受控 SSH 环境探测与 Docker Compose 部署（106）、固定 Python 模板与主机变更锁（109）、写工具治理与限流审计（114）、单次审批绑定与证据核验（116），以及多模型自定义 OpenAI 兼容端点接入（059）。但运维人员在授权 Linux 主机上部署本地大模型推理服务时，仍需手工核查 GPU/驱动/容器工具链、手工拼接镜像与模型拉取命令、手工验收 `/v1/models` 与推理可用性，并在设置页手动抄写地址和密钥。

本特性新增一组 `ops_llm_*` MCP 工具与主进程大模型部署服务，使 Agent 能够在**已授权 SSH 目标**上安全、可追溯地完成本地大模型推理服务的**预检、规划、审批部署、健康验收、停启回滚卸载与一键接入 OpsWharf**。

核心目标：

1. **双推理框架覆盖**：支持 **Ollama**（CPU / NVIDIA GPU）与 **vLLM**（Docker 部署，仅限 NVIDIA GPU，OpenAI 兼容接口）；无可用 NVIDIA GPU 时 vLLM 预检明确阻断并说明原因。
2. **闭环受控生命周期**：完整覆盖只读预检 → 部署计划（绑定目标修订与哈希）→ 弹窗审批（生产二次确认、单次消费）→ 拉取镜像/模型（HuggingFace / ModelScope / 离线目录）→ 启动服务 → 健康检查（`/v1/models` + 一次测试推理）→ 停止 / 回滚 / 卸载。
3. **一键接入 059 多模型**：部署并验收通过后，支持经审批将推理端点登记为 OpsWharf 自定义 OpenAI 兼容模型（`openai-completions`），密钥仅经主进程加密存储，不落明文、不进对话与审计。
4. **复用既有治理与界面**：严格复用 106/109/114/116/059 机制与现有 Agent 对话、审批弹窗、任务进度卡、AI 治理写工具开关，不新增独立页面。

## 2. 范围

### 做

- 新增主进程大模型部署领域服务、持久化仓储与固定 Python 远端执行模板（`llm-deploy.py`）。
- 新增 10 个 `ops_llm_*` MCP 工具（5 个只读、5 个受控写工具），按固定顺序追加到现有 MCP 工具注册表末尾，不改动既有 115 个工具顺序与契约。
- 预检覆盖 OS/版本/架构、CPU/内存、磁盘空间、Docker/Compose、NVIDIA GPU/驱动/显存、`nvidia-container-toolkit`、目标端口监听状态、固定白名单来源连通性（或离线目录完整性）。
- 支持模型来源：`huggingface`、`modelscope`、`offline`（以及 Ollama 原生镜像源 `ollama`）。
- 审批计划与执行绑定目标连接修订、框架、加速器、镜像、模型、端口、绑定地址、关键推理参数、计划哈希（SHA-256）与有效期（5 分钟，单次消费）。
- 健康检查强制包含 `/v1/models` 模型存在校验 + 一次最小 token 测试推理，二者均通过才判定健康通过。
- 停止、回滚、卸载、接入 059 均作为独立写工具纳入 114 `WRITE_TOOLS` 治理清单，支持独立禁用、审批前后复核策略与生产二次确认。
- 全链路纳入审计 JSONL、任务进度卡、主机变更锁（`withDeploymentLock`）与进程级限流（`AgentToolGate`）。

### 不做

- 不做模型训练、微调（LoRA / SFT）、量化转换或权重导出。
- 不做多机分布式推理（Ray / Tensor Parallel 跨节点 / vLLM 多机集群）。
- 不做自动安装、升级或卸载显卡驱动（NVIDIA Driver / CUDA Toolkit）及 `nvidia-container-toolkit`；缺失时仅在预检报告阻断原因与人工处理指引。
- 不做 Kubernetes / Helm 大模型部署（不在 107/115 范围内扩展）。
- 不新增独立前端页面，不向 Copilot 开放任何工具。
- 不做打包发布、不合并 `main`、不修改未指定的既有文档或既有接口契约。
- 本规格不包含 `test-report.md`（留给「船检」在验收阶段产出）。

## 3. 推理框架与环境支持矩阵

### 3.1 主机基础矩阵（沿用 106）

- 操作系统：Ubuntu 22.04 / 24.04、Debian 12、Rocky Linux 8 / 9、AlmaLinux 8 / 9、CentOS Stream 9；CentOS 7 与未验证发行版一律阻断。
- CPU 架构：首批仅支持 `x86_64`。
- 基础组件：Linux Python 3（`/usr/bin/python3`）、已安装且可访问本机套接字（`unix:///var/run/docker.sock`）的 Docker Engine 与 Compose v2+。
- 权限：目标 SSH 账号具备访问本机 Docker 套接字与受管目录（默认 `$HOME/.opswharf-llm`）读写权限；禁止隐式 `sudo` 或自动提权。

### 3.2 框架矩阵

| 维度 | Ollama | vLLM |
|---|---|---|
| 部署形态 | 受管 Docker 容器（默认固定版本标签 `ollama/ollama:<pinned>`，见第 10 节待确认项） | 受管 Docker 容器（默认固定版本标签 `vllm/vllm-openai:<pinned>`） |
| 计算硬件 | CPU 或 NVIDIA GPU（`accelerator: 'auto' \| 'cpu' \| 'gpu'`） | **仅限 NVIDIA GPU**（`accelerator` 固定为 `'gpu'`） |
| 无 GPU 行为 | `gpu` 模式阻断并提示可切换 `cpu`；`auto` 回落 `cpu` 并在报告与计划中显式标注 | **预检硬阻断**，明确报错「vLLM 仅支持 NVIDIA GPU，当前主机未检测到可用 NVIDIA GPU 或驱动；若需 CPU 推理请改用 Ollama」 |
| 容器 GPU 运行时 | 仅 `gpu` 模式要求 `nvidia-container-toolkit` 与 Docker `nvidia` runtime/CDI | 强制要求 `nvidia-container-toolkit` 与 Docker `nvidia` runtime/CDI，缺失直接阻断 |
| 默认监听端口 | `11434`（内置 `/v1/models` 与 `/v1/chat/completions`） | `8000`（OpenAI 兼容 `/v1/models` 与 `/v1/chat/completions`） |
| 默认绑定地址 | `127.0.0.1`（显式允许指定 `0.0.0.0` 时在审批弹层提示端口对外暴露风险） | `127.0.0.1`（同左；且默认强制启用随机生成 `--api-key` 保护） |
| 支持模型来源 | `ollama`（Ollama 库）、`huggingface`（`hf.co/...` GGUF）、`modelscope`（GGUF 下载后导入）、`offline`（本地 GGUF/Modelfile 目录） | `huggingface`、`modelscope`（`VLLM_USE_MODELSCOPE=true`）、`offline`（宿主机本地模型目录只读挂载 `:ro`） |

### 3.3 预检硬阻断条件

以下任一条件成立时，`ops_llm_probe` 返回结构化 `blockers`，`ops_llm_plan` 直接拒绝生成计划：

1. OS、版本、架构或 Python 3 不在支持矩阵内，或 Docker Engine 不可访问。
2. `framework = 'vllm'` 或 `accelerator = 'gpu'` 时：无 NVIDIA GPU、`nvidia-smi` 不可用/驱动版本缺失、缺少 `nvidia-container-toolkit` / Docker NVIDIA 运行时，或可用显存低于声明阈值（`minVramMiB`）。
3. 模型缓存目录（或离线模型目录）所在挂载点可用磁盘空间不足（默认最低 `10 GiB`，或低于计划声明的 `minDiskGiB`）或目录不可写。
4. 请求端口已被非本受管服务进程监听，或端口监听状态无法核对（`unknown`）。
5. 模型来源为 `offline` 时：目录不存在、不是真实目录（存在符号链接/路径穿越）、权限不安全，或缺少框架必需文件（vLLM 要求存在 `config.json`；Ollama 离线目录要求存在 `.gguf` 或合法 `Modelfile`）。
6. 模型来源为远端仓库且对应固定白名单端点网络探测失败（无外网时提示改用 `offline` 离线目录或合法镜像站）。

## 4. MCP 工具契约（`ops_llm_*`）

新增 10 个工具，严格追加至 `EXPECTED_TOOL_ORDER` 末尾，不得改变既有 115 个工具的顺序、名称或模式。全部写工具同步录入 `apps/desktop/src/shared/contracts/write-tools.ts`（`WRITE_TOOLS`），确保 114 治理清单、治理 UI、审批前后策略复核与注册契约测试完全一致。

### 4.1 工具总览与读写分类

| # | 工具名 | 读写 | 需审批 | 114 治理名 | 职责摘要 |
|---|---|---|---|---|---|
| 1 | `ops_llm_probe` | 只读 | 否 | — | 探测主机 OS、GPU/驱动、显存、`nvidia-container-toolkit`、磁盘、端口与来源连通性，按目标框架输出阻塞项与警告 |
| 2 | `ops_llm_plan` | 只读 | 否 | — | 校验预检与参数，生成绑定目标修订、框架、镜像、模型、端口、参数、哈希与 5 分钟有效期的只读部署计划 |
| 3 | `ops_llm_apply` | **写** | **是** | `ops_llm_apply` | 单次消费 `planId` + `planHash`，弹窗审批后拉取镜像/模型、启动服务并执行 `/v1/models` + 测试推理健康检查 |
| 4 | `ops_llm_status` | 只读 | 否 | — | 按 `deployId`（或服务名）读取同目标受管部署记录、历史版本、健康与恢复状态，不触发变更 |
| 5 | `ops_llm_verify` | 只读 | 否 | — | 对指定受管部署实时复验容器运行态、`/v1/models` 模型匹配与一次测试推理，不改写历史结论 |
| 6 | `ops_llm_logs` | 只读 | 否 | — | 返回受管部署容器日志行数、错误/OOM 命中数、脱敏短尾与本地证据引用，禁止返回原始未脱敏日志 |
| 7 | `ops_llm_stop` | **写** | **是** | `ops_llm_stop` | 单独审批后停止指定受管推理容器，保留模型缓存与历史归档，验证服务停止与端口释放 |
| 8 | `ops_llm_rollback` | **写** | **是** | `ops_llm_rollback` | 对明确指定的失败或异常部署单独审批，按同目标已核验历史版本归档恢复并重新验活 |
| 9 | `ops_llm_uninstall` | **写** | **是** | `ops_llm_uninstall` | 单独审批后移除受管容器与受管配置；默认保留模型权重目录，`purgeWeights=true` 时按高风险强制二次确认 |
| 10 | `ops_llm_register_provider` | **写** | **是** | `ops_llm_register_provider` | 审批后将已通过健康检查的部署一键登记为 059 自定义 OpenAI 兼容模型提供商，密钥仅加密写入本机 |

### 4.2 工具入参与返回契约要点

所有工具均启用 `additionalProperties: false` 严格白名单字段校验，**禁止模型传入连接修订（`revision`）、主机地址、SSH 凭据、原始脚本或明文 Token**：

1. **`ops_llm_probe`**
   - 入参：`connectionId`（必填）、`framework`（`'ollama' | 'vllm'`，必填）、`accelerator?`（`'auto' | 'cpu' | 'gpu'`）、`port?`（1–65535，默认 Ollama 11434 / vLLM 8000）、`modelSource?`（`'huggingface' | 'modelscope' | 'offline' | 'ollama'`）、`offlineModelDir?`（`offline` 必填，绝对路径白名单校验）、`modelCacheDir?`（默认 `$HOME/.opswharf-llm`）、`minDiskGiB?`（正整数，默认 10）、`minVramMiB?`（正整数）、`hfMirror?`（仅允许白名单 HTTPS 源，如 `https://hf-mirror.com`）。
   - 返回：`LlmProbeReport`（含 `connectionId`、`revision`、`checkedAt`、`evidenceRef`、`host`、`docker`、`gpu`、`toolkit`、`disk`、`port`、`network`、`offlineDir`、`resolvedAccelerator`、`blockers`、`warnings`、`summary`）。缺失数据用 `null` 或 `'unknown'`，不透出原始 `stdout`/`stderr`。
2. **`ops_llm_plan`**
   - 入参：`connectionId`、`serviceName`（`/^[a-z0-9][a-z0-9_-]{0,47}$/`）、`framework`（`'ollama' | 'vllm'`）、`accelerator?`、`image?`（合法镜像引用，默认内置固定版本标签，禁止 `:latest` 无确认风险提示）、`model`（模型标识，如 `qwen2.5:7b` 或 `Qwen/Qwen2.5-7B-Instruct`）、`servedModelName?`（对外 `/v1/models` 暴露名称）、`modelSource`（`'huggingface' | 'modelscope' | 'offline' | 'ollama'`）、`offlineModelDir?`、`modelCacheDir?`、`port`（1–65535）、`bindHost?`（仅 `'127.0.0.1' | '0.0.0.0'`，默认 `'127.0.0.1'`）、`hfMirror?`、`hostTokenFile?`（可选，仅允许指向目标机登录用户 `$HOME` 内只读 token 文件如 `~/.cache/huggingface/token`，主进程与模板绝不回显其内容）、`params?`（白名单结构化参数：vLLM 允许 `tensorParallelSize`、`gpuMemoryUtilization`（0.1–0.98）、`maxModelLen`、`dtype`（`'auto' | 'float16' | 'bfloat16'`）、`quantization?`；Ollama 允许 `numCtx`、`keepAlive`、`numParallel`）、`startupTimeoutSec?`（60–1800，默认 300）、`rollbackVersion?`（可选正整数，须匹配同目标已核验历史成功版本）。
   - 返回：`LlmDeployPlan`（含 `planId`、`planHash`、`expiresAt`、`connectionId`、`connectionName`、`revision`、`env`、`serviceName`、`version`、`framework`、`resolvedAccelerator`、`image`、`model`、`modelSource`、`port`、`bindHost`、`params`、`steps`、`changes`、`warnings`、`rollback`）。只读，不拉取镜像、不上传文件、不修改主机。
3. **`ops_llm_apply`**
   - 入参：`connectionId`、`planId`、`planHash`（三项均必填）。
   - 返回：`LlmDeployReceipt`（含 `planId`、`planHash`、`approvalId`、`deployId`、`serviceName`、`version`、`framework`、`status`（`'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'manual_takeover'`）、`healthStatus`（`'passed' | 'failed' | 'skipped'`）、`verify`（`/v1/models` 与测试推理摘要、耗时 ms）、`recovery?`、`evidenceRef`、`summary`）。
4. **`ops_llm_status`**
   - 入参：`connectionId`、`deployId?`、`serviceName?`、`limit?`（1–20）。
   - 返回：受管部署记录摘要（同目标且修订校验通过；注明历史记录不代替实时健康）。
5. **`ops_llm_verify`**
   - 入参：`connectionId`、`deployId`。
   - 返回：`LlmVerifyResult`（`deployId`、`ok`、`containerRunning`、`modelsEndpointOk`、`expectedModelPresent`、`inferenceOk`、`latencyMs`、`sampleOutputPreview`（已脱敏且标记 `untrusted: true`）、`evidenceRef`、`checkedAt`、`summary`）。不修改历史部署记录状态。
6. **`ops_llm_logs`**
   - 入参：`connectionId`、`deployId`、`tail?`（20–500，默认 100）。
   - 返回：`{ deployId, serviceName, lineCount, errorLines, oomDetected, tailSummary, evidenceRef, untrusted: true, suspicious }`；尾部文本严格经过 `sshEvidence()` 脱敏与提示注入隔离。
7. **`ops_llm_stop`**
   - 入参：`connectionId`、`deployId`。
   - 返回：`{ planId, planHash, approvalId, deployId, serviceName, status, verified, portReleased, evidenceRef, summary }`。
8. **`ops_llm_rollback`**
   - 入参：`connectionId`、`deployId`（待恢复的失败/异常部署）、`rollbackVersion`（目标历史已核验成功版本号）。
   - 返回：新建恢复部署的 `LlmDeployReceipt`（含 `rollbackOf`、`recovery`；原失败记录保留 `failed` 并在 `recovery` 关联本次恢复结果，绝不改判原失败为成功）。
9. **`ops_llm_uninstall`**
   - 入参：`connectionId`、`deployId`、`purgeWeights?`（布尔，默认 `false`）。
   - 返回：`{ planId, planHash, approvalId, deployId, serviceName, status, verified, containerRemoved, weightsPurged, evidenceRef, summary }`。
10. **`ops_llm_register_provider`**
    - 入参：`connectionId`、`deployId`、`providerId`（匹配 059 规则 `/^[a-z0-9][a-z0-9-]{0,31}$/` 且非保留名）、`label?`、`endpointMode?`（`'direct' | 'tunnel'`，默认按 `bindHost` 决定）、`localTunnelPort?`（`endpointMode='tunnel'` 时可选指定 1024–65535）、`contextWindow?`、`maxTokens?`、`input?`（默认 `['text']`）、`activate?`（布尔，默认 `false`；为 `true` 时在当前轮空闲后 `deferModelReload()` 生效）。
    - 返回：`{ planId, planHash, approvalId, deployId, providerId, label, modelId, baseURL, keyConfigured: true, keyPreview, activated: boolean, effective: 'saved' | 'next_start', verified: true, summary }`（绝不返回明文 API Key）。

## 5. 核心流程与状态机

```text
ops_llm_probe (只读预检)
   │  blockers > 0 → 直接阻断，输出阻塞项与人工处理指引
   ▼
ops_llm_plan (只读计划，绑定 revision + 参数 + planHash，5 分钟有效)
   │  用户仅要求方案/预览 → 在此停止
   ▼
ops_llm_apply (消费计划 → 弹窗审批 / 生产二次确认 → 复核策略与范围 → 持主机锁)
   ├─ 阶段 A：远端前置复核（镜像/端口/GPU/目录/归档哈希）
   ├─ 阶段 B：拉取镜像与模型（HuggingFace / ModelScope / 离线目录校验；短生命周期拉取隔离 Token）
   ├─ 阶段 C：启动受管推理容器（固定标签、非特权、资源与端口绑定）
   ├─ 阶段 D：健康检查（轮询 /v1/models 确认模型就绪 + 1 次最小测试推理）
   │     ├─ 均通过 → status=succeeded, healthStatus=passed → 可选 ops_llm_register_provider 接入 059
   │     ├─ 健康明确失败且已授权 rollbackVersion → 锁内恢复已核验历史版本并复验（原部署仍记 failed）
   │     └─ 取消 / 超时 / 断连 / 回执不完整 → status=manual_takeover，禁止自动重放写入
   ▼
后续受控运维：ops_llm_status / ops_llm_verify / ops_llm_logs / ops_llm_stop / ops_llm_rollback / ops_llm_uninstall
```

关键流转规则：

1. **只读与草稿硬守卫**：当任务处于 `read_only` / `draft` 模式或 `taskWriteBlock()` 非空时，5 个写工具在解析敏感参数与弹审批前即被拒绝并记一条 `approval: 'denied'` 审计。
2. **计划单次消费与漂移失效**：`ops_llm_apply` 在弹出审批窗**之前**即从内存映射删除 `planId`，防止并发重复消费；审批返回后再次校验 `signal`、任务范围、目标连接 `revision`、治理策略与计划哈希，任一变化立即拒绝执行。
3. **主机级互斥锁**：`apply`、`stop`、`rollback`、`uninstall` 均通过 `withDeploymentLock(connectionId, ...)` 获取与 106/109/113 共享的主机变更锁，避免同一主机并发变更 Docker/端口/服务。计划生成和审批等待期间不持锁。
4. **中断与重启恢复**：应用重启时将本地持久化的 `running` 部署记录标记为 `interrupted` + `manual_takeover`，不自动续跑或重放。
5. **回滚严格约束**：`ops_llm_rollback` 与 `ops_llm_apply` 自动恢复均仅允许恢复**同目标、同 `serviceName`、经历史健康验收通过且本地归档哈希一致**的版本，拒绝猜测配置；回滚不恢复被外部改动的数据卷内容，恢复失败转人工接管。

## 6. 数据模型与持久化契约

在 `apps/desktop/src/shared/contracts/llm-deploy.ts` 定义共享类型，并由 `apps/desktop/src/shared/api.ts` 统一导出（不改变现有导出类型）：

- `LlmFramework = 'ollama' | 'vllm'`
- `LlmAccelerator = 'auto' | 'cpu' | 'gpu'`
- `LlmModelSource = 'huggingface' | 'modelscope' | 'offline' | 'ollama'`
- `LlmDeployStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'manual_takeover' | 'stopped' | 'uninstalled'`
- `LlmProbeReport`、`LlmDeployPlan`、`LlmDeployRecord`、`LlmDeployReceipt`、`LlmVerifyResult`、`LlmLogsSummary`、`LlmRegisterProviderReceipt`

本地持久化（`userData` 下）：

- 部署记录：`userData/llm-deployments.json`（原子写 + 串行队列，最多保留 200 条，结构与 `deploy.repository.ts` 一致；**严禁存储任何 Token 或 API Key**）。
- 版本归档：`userData/llm-deploy-versions/<connectionId>/<serviceName>/v<N>.json`（权限 `0600`，按服务滚动保留最近 5 版，记录规格与 `specHash` 用于回滚核验，同样不含明文密钥）。
- vLLM 受管端点密钥：部署时主进程生成的随机 API Key 仅通过 `safeStorage` 存为 `llm:deploy:<deployId>`（在 `uninstall` 时同步清除），接入 059 时由主进程直接读取并写入 `ai:provider:<providerId>`，全程不经模型上下文、渲染层或日志文件。

## 7. 安全红线与治理边界

1. **默认拒绝与任务 Scope**：所有工具入口先经 `assertInScope` + `scopeRevision` 核验；未授权连接、修订过期、取消信号触发均零执行并留审计。
2. **两阶段审批与生产二次确认**：所有写操作弹出 116 统一审批弹窗，展示目标名称/环境、计划编号、计划哈希、框架、镜像、模型、端口/绑定地址、影响面与恢复方式；生产环境（`env === 'prod'`）以及高风险操作（`bindHost='0.0.0.0'`、`purgeWeights=true`、`uninstall`、`rollback`）强制勾选二次确认。
3. **脚本与命令参数安全**：所有远端操作固定收敛在 `apps/desktop/src/main/connectors/llm-deploy.py`，经 `sshDeploymentExecutor` 使用 `posixQuote` 调用 `/usr/bin/python3 -I -c <program>`，业务参数经 stdin JSON 传入；Python 内部全量 `subprocess.run(argv, shell=False)`，彻底杜绝命令注入。
4. **凭据零泄露**：
   - `HF_TOKEN`、`MODELSCOPE_API_TOKEN`、推理服务 `VLLM_API_KEY` 严禁作为 MCP 工具明文参数传入，严禁写入日志、审计 JSONL、错误信息、归档文件、提交或对话消息。
   - 若部署需访问私有 HuggingFace / ModelScope 模型，仅允许引用目标主机用户 `$HOME` 内既有的只读 token 文件（`0600`、`O_NOFOLLOW`），由远端模板在短生命周期 `--rm` 拉取容器内通过 `--env-file`（`0600` 临时文件，`finally` 立即删除）加载，拉取完成后销毁容器，长驻推理容器不保留仓库 Token。
   - `context.ts` 中 `ops_llm_*` 全部只读/写工具的审计 `args` 均先清空为 `'{}'`，仅记录结构化安全字段（`planId`、`planHash`、`approvalId`、`deployId`、`status`、`verified`、`evidenceRef`）；同步在 `mask.ts` 与 `ssh-evidence.ts` 补充 `hf_...`、`ms-...` 令牌脱敏规则。
5. **容器归属隔离**：受管容器统一打标签 `opswharf.managed=llm-deploy`、`opswharf.llm.service`、`opswharf.llm.deploy_id`、`opswharf.llm.framework`、`opswharf.llm.version`。`stop` / `rollback` / `uninstall` / `logs` 操作前必须核对容器标签与记录一致，绝不误操作非受管容器。
6. **结果未知转人工**：SSH 断连、超时、取消、回执截断或 JSON 解析失败时，统一收敛为 `manual_takeover`（或 `interrupted`），明确输出最后已知阶段与人工核查指引，绝不自动重试写入。

## 8. 界面与交互约束

- **无新页面**：复用现有 Agent 对话流、116 共用审批弹窗、Agent 任务进度卡（`agentTask:event`）、AI 治理弹窗（`WRITE_TOOLS` 写工具独立开关）与「设置 → AI 助手」（059 自定义提供商卡片）。
- **任务进度卡展示**：沿用现有 ACP `todo_write` / `tool_call` / `tool_result` / `approval` 事件链路，呈现预检、计划、审批、部署与验证各阶段摘要与失败证据；不向聊天或任务历史透出原始未脱敏日志或思考原文。
- **不向 Copilot 开放**：Copilot 仍不挂载 MCP 工具，仅作知识问答。

## 9. 验收标准

### 9.1 本地自动化与隔离验收（阶段二必达）

1. **契约与治理一致性**：`registry.test.ts`、`tool-contract.test.ts`、`deployment-governance.test.ts` 全部通过；既有 115 个工具顺序与签名零变化，新增 10 个 `ops_llm_*` 工具按序注册，5 个写工具与 `WRITE_TOOLS` / `DENIABLE_WRITE_TOOLS` 一一对应且可独立禁用。
2. **预检与阻断单测**：覆盖支持矩阵、Ollama CPU/GPU/auto、vLLM 无 GPU 硬阻断、缺 `nvidia-container-toolkit` 阻断、磁盘不足、端口占用、离线目录符号链接/缺 `config.json` 阻断、未知字段与非法参数拒绝。
3. **审批与并发安全单测**：覆盖未授权目标零执行、只读/草稿模式零执行、计划过期/哈希不匹配/修订变化/审批返回后策略加严拒绝、单次消费防并发重放、`withDeploymentLock` 同机互斥、超时/取消/断连转 `manual_takeover` 不重放。
4. **Python 模板离线校验脚本**：在无真实 GPU 环境下使用模拟 `docker` / `nvidia-smi` / 本地 HTTP Mock（`/v1/models` + `/v1/chat/completions`）离线验证 `llm-deploy.py` 的预检、部署、健康检查、日志脱敏、停止、回滚、卸载及异常回退。
5. **059 接入与密钥零泄露单测**：覆盖 `ops_llm_register_provider` 写入 `ai-models.json` 与 `safeStorage`、密钥脱敏预览、`activate: true` 触发 `deferModelReload()`、审计 JSONL / 错误信息 / 日志 / 归档检索不到任何 canary 令牌或 API Key。
6. **工程门禁**：`npm run typecheck`、非集成全量单测与隔离构建全部通过。

### 9.2 真机与 GPU 联调项（无真实 GPU 测试机，明确标注「待联调」）

以下项在缺乏真实 NVIDIA GPU Linux 主机时**明确标为「待联调」**，不得以模拟测试冒充真机通过，留待具备真机环境后由研发与「船检」在 `test-report.md` 联合记录证据：

- **[待联调-1]** 真实 Linux CPU 主机上 Ollama Docker 部署、模型拉取（Ollama/HF/ModelScope/离线目录）、`/v1/models` + 测试推理及 059 接入端到端验证。
- **[待联调-2]** 真实 NVIDIA GPU Linux 主机（含驱动与 `nvidia-container-toolkit`）上 vLLM Docker 部署、显存预检、长耗时拉取、`/v1/models` + 测试推理、停止/回滚/卸载及 059 接入端到端验证。
- **[待联调-3]** 真实 SSH 断连 / 中途取消 / OOM 启动失败场景下的容器现场状态核对与人工接管演练。
- **[待联调-4]** 真实桌面会话下 Agent 多轮自然语言编排、生产二次确认弹窗与任务进度卡完整交互走查。

## 10. 已知范围冲突、歧义与待「灯塔」确认项

在核对 059/106/109/114/116 既有代码后，识别出以下 5 项设计边界/潜在冲突，**未擅自改动既有契约**，提请「灯塔」评审确认：

| # | 议题 | 现状核实 | 规格推荐方案 | 需确认点 |
|---|---|---|---|---|
| Q1 | **059 自定义提供商 API Key 必填限制** | `ai-model-settings.service.ts` 要求自定义提供商必须有非空密钥（`available = Boolean(key)`），否则 `activate` 抛错；而 Ollama 默认无鉴权 | vLLM 由主进程自动生成高熵随机 Key 同步注入容器与 `safeStorage`；Ollama 写入本机占位 Key（如 `ollama-local`）以**不改动 059 现有契约** | 确认沿用占位 Key 保持 059 零改动，还是允许修改 059 契约支持无 Key 模式？ |
| Q2 | **Ollama 部署形态** | 106 已完善 Docker 底座，但部分存量机器可能倾向宿主机原生 Ollama | 首期 Ollama 与 vLLM **统一采用受管 Docker 容器**（复用 106 底座与标签隔离，便于停止/回滚/卸载），不自动在宿主机安装二进制包 | 确认 Ollama 首期是否仅支持 Docker 形态，还是需要兼容宿主机 systemd Ollama？ |
| Q3 | **私有模型仓库 Token 输入方式** | 110/114/116 明确禁止在对话中粘贴或经 MCP 工具参数传递凭据，且本期无新页面 | 首期公开模型与离线目录免 Token；私有 HF/ModelScope 模型仅允许引用目标主机用户 `$HOME` 内既有的只读 `0600` token 文件（由远端模板在短生命周期拉取容器内消费，不回显） | 确认该机制是否满足安全红线与首期场景，后续是否需要本机弹窗录入凭据？ |
| Q4 | **059 接入后的网络可达性（回环 vs 局域网绑定）** | OpsWharf 的 `dsh` 运行在本机桌面；若远端容器仅绑定 `127.0.0.1`，桌面无法直连 `http://<ssh-host>:<port>/v1` | 默认 `bindHost=127.0.0.1`（安全优先）；`ops_llm_register_provider` 支持 `endpointMode='tunnel'`（复用 `tunnel.service.ts` 建本地回环转发 `127.0.0.1:<localPort>`）或当部署显式选 `bindHost='0.0.0.0'` 时直连 `http://<ssh-host>:<port>/v1`（vLLM 强制带 Key） | 确认一期 `ops_llm_register_provider` 是否同时支持 `direct` 与 `tunnel` 模式（注意 SSH 隧道随桌面重启断开，需提示）？ |
| Q5 | **大模型权重长耗时拉取与 15 分钟任务超时** | `agent-task.repository.ts` 默认 `taskTimeoutMs = 15 * 60_000`；大镜像/大模型权重在弱网下可能超过 15 分钟 | 单次 `ops_llm_apply` 支持 `startupTimeoutSec`（默认 300s、上限 1800s，不修改全局 `defaultTaskBudget`）；超长拉取优先推荐镜像源或离线目录，超时严格转 `manual_takeover` 并通过 `ops_llm_status` 核对现场，不自动重放 | 确认一期是否保持同步等待（上限 30 分钟内受任务信号约束），还是拆分为异步拉取任务 + 轮询？ |
