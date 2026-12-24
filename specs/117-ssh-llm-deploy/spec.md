# 117 SSH Agent 部署大模型（117-ssh-llm-deploy）

> 状态：阶段一规格复审版（已按「灯塔」首轮评审意见完成全部 7 项必改项、5 项建议项及 Q1–Q5 决策收敛）  
> 关联规格：[059 多模型提供商接入](../059-multi-model-providers/spec.md)、[106 SSH 直连环境与 Docker 部署](../106-ssh-deployment-docker/spec.md)、[109 超级 SSH 智能体通用任务能力](../109-super-ssh-agent-core/spec.md)、[114 治理、可观测性与完整回归](../114-deployment-governance/spec.md)、[116 自适应输出与受控交付](../116-ai-adaptive-response/spec.md)

## 1. 背景与目标

OpsWharf 已具备受控 SSH 环境探测与 Docker 部署（106）、固定 Python 模板与主机变更锁（109）、写工具治理与限流审计（114）、单次审批绑定与证据核验（116），以及多模型自定义 OpenAI 兼容端点接入（059）。但运维人员在授权 Linux 主机上部署本地大模型推理服务时，仍需手工核查 GPU/驱动/容器工具链、手工拼接镜像与模型拉取命令、手工验收 `/v1/models` 与推理可用性，并在设置页手动抄写地址和密钥。

本特性新增一组 `ops_llm_*` MCP 工具与主进程大模型部署服务，使 Agent 能够在**已授权 SSH 目标**上安全、可追溯地完成本地大模型推理服务的**预检、规划、审批部署、健康验收、停启回滚卸载与一键接入 OpsWharf**。

核心目标：

1. **双推理框架覆盖**：支持 **Ollama**（CPU / NVIDIA GPU，受管 Docker 容器）与 **vLLM**（受管 Docker 容器，仅限 NVIDIA GPU，OpenAI 兼容接口）；无可用 NVIDIA GPU 时 vLLM 预检明确阻断并说明原因。
2. **闭环受控生命周期**：完整覆盖只读预检 → 部署计划（绑定目标完整修订与哈希）→ 弹窗审批（生产与高危二次确认、单次消费）→ 拉取镜像/模型（HuggingFace / ModelScope / 离线目录 / Ollama 库）→ 启动服务 → 健康检查（`/v1/models` + 一次测试推理）→ 停止 / 回滚 / 卸载。
3. **一键接入 059 多模型**：部署并验收通过后，支持经审批将推理端点登记为 OpsWharf 自定义 OpenAI 兼容模型（`openai-completions`），密钥仅经主进程加密存储，不落明文、不进对话与审计，且不破坏 059 现有 IPC 与配置文件契约。
4. **复用既有治理与界面**：严格复用 106/109/114/116/059 机制与现有 Agent 对话、审批弹窗、任务进度卡、AI 治理写工具开关，不新增独立页面。

## 2. 范围

### 做

- 新增主进程大模型部署领域服务、持久化仓储与固定 Python 远端执行模板（`llm-deploy.py`）。
- 新增 10 个 `ops_llm_*` MCP 工具（5 个只读、5 个受控写工具），按固定顺序追加到现有 MCP 工具注册表末尾，不改动既有 115 个工具顺序与契约。
- 预检覆盖 OS/版本/架构、CPU/内存、磁盘空间、Docker CLI 与本机 Docker Engine、NVIDIA GPU/驱动/卡数/显存、`nvidia-container-toolkit`、目标端口监听状态、固定白名单来源连通性（或离线目录完整性）。
- 支持模型来源：`huggingface`、`modelscope`、`offline`（以及 Ollama 原生镜像源 `ollama`）。
- 审批计划与执行绑定目标完整连接修订（`deployTargetRevision`）、框架、加速器、镜像、模型、端口、绑定地址、关键推理参数、计划哈希（SHA-256）与有效期（5 分钟，单次消费）。
- 健康检查强制包含 `/v1/models` 模型存在校验 + 一次最小 token 测试推理，二者均通过才判定健康通过。
- 停止、回滚、卸载、接入 059 均作为独立写工具纳入 114 `WRITE_TOOLS` 治理清单，支持独立禁用、审批前后复核策略与高危/生产二次确认。
- 全链路纳入审计 JSONL、任务进度卡、主机变更锁（`withDeploymentLock`）与进程级限流（`AgentToolGate`）。

### 不做

- 不做模型训练、微调（LoRA / SFT）、量化转换或权重导出。
- 不做多机分布式推理（Ray / 跨节点 Tensor Parallel / vLLM 多机集群）。
- 不做自动安装、升级或卸载显卡驱动（NVIDIA Driver / CUDA Toolkit）及 `nvidia-container-toolkit`；缺失时仅在预检报告阻断原因与人工处理指引。
- 不做宿主机原生 systemd Ollama 安装或接管（一期统一受管 Docker 容器形态）。
- 不做 Kubernetes / Helm 大模型部署（不在 107/115 范围内扩展）。
- 不新增独立前端页面，不新增 IPC 通道，不向 Copilot 开放任何工具。
- 不做打包发布、不合并 `main`、不修改未指定的既有文档或既有接口契约。
- 本规格不包含 `test-report.md`（留给「船检」在验收阶段产出）。

## 3. 推理框架与环境支持矩阵

### 3.1 主机基础矩阵（沿用 106 操作系统与架构矩阵）

- 操作系统：Ubuntu 22.04 / 24.04、Debian 12、Rocky Linux 8 / 9、AlmaLinux 8 / 9、CentOS Stream 9；CentOS 7 与未验证发行版一律阻断。
- CPU 架构：首批仅支持 `x86_64`。
- 基础组件：Linux Python 3（`/usr/bin/python3`）、已安装且可访问本机套接字（`unix:///var/run/docker.sock`）的 Docker CLI 与 Docker Engine（本期采用受管单容器 `docker` CLI 方案，**不要求 `docker compose` v2+**）。
- 权限：目标 SSH 账号具备访问本机 Docker 套接字与受管目录（默认 `$HOME/.opswharf-llm`）读写权限；禁止隐式 `sudo` 或自动提权。

### 3.2 框架矩阵与镜像策略

| 维度 | Ollama | vLLM |
|---|---|---|
| 部署形态 | 受管 Docker 单容器（一期不做宿主机原生 systemd 安装） | 受管 Docker 单容器 |
| 默认固定镜像 | `ollama/ollama:0.5.7`（主进程常量集中维护，禁止隐式 `:latest`） | `vllm/vllm-openai:v0.7.3`（主进程常量集中维护，禁止隐式 `:latest`） |
| 自定义 `image` 规则 | 仅允许合法仓库 + 显式固定版本标签或 `@sha256:` 摘要，禁止 `:latest`、无标签、含凭据或空白字符；偏离默认镜像时强制标 `highRisk: true` 触发二次确认 | 同左 |
| 计算硬件 | CPU 或 NVIDIA GPU（`accelerator: 'auto' \| 'cpu' \| 'gpu'`） | **仅限 NVIDIA GPU**（`accelerator` 固定为 `'gpu'`） |
| 无 GPU 行为 | `gpu` 模式阻断并提示可切换 `cpu`；`auto` 回落 `cpu` 并在报告与计划中显式标注 | **预检硬阻断**，明确报错「vLLM 仅支持 NVIDIA GPU，当前主机未检测到可用 NVIDIA GPU 或驱动；若需 CPU 推理请改用 Ollama」 |
| 容器 GPU 运行时 | 仅 `gpu` 模式要求 `nvidia-container-toolkit` 与 Docker `nvidia` runtime/CDI | 强制要求 `nvidia-container-toolkit` 与 Docker `nvidia` runtime/CDI，缺失直接阻断 |
| 默认监听端口 | `11434`（内置 `/v1/models` 与 `/v1/chat/completions`） | `8000`（OpenAI 兼容 `/v1/models` 与 `/v1/chat/completions`） |
| 绑定地址约束 | **一期仅允许 `127.0.0.1`**（全面禁止 `0.0.0.0` 明文直连；Ollama 服务端默认无鉴权） | **一期仅允许 `127.0.0.1`**（全面禁止 `0.0.0.0` 明文直连，不引入安全例外；且默认强制启用 `sk-ow-` 随机 `VLLM_API_KEY`） |
| 数据卷与模型名约束 | 容器 `/root/.ollama` 绑定宿主机 `$HOME/.opswharf-llm/services/<serviceName>/ollama`；**禁止传入 `servedModelName`**，严格以 `model` 标签为准 | 模型缓存目录绑定 `$HOME/.opswharf-llm/services/<serviceName>/cache`；支持可选 `servedModelName`（传入 `--served-model-name`） |
| 支持模型来源 | `ollama`（Ollama 库）、`huggingface`（原生 `ollama pull hf.co/<model>` 公开 GGUF）、`modelscope`（原生 `ollama pull modelscope.cn/<model>` 公开 GGUF；私有权重不支持 `hostTokenFile`，请改用 `offline` 离线目录）、`offline`（本地 `.gguf` 离线目录，由固定模板生成仅含 `FROM` 与白名单 `PARAMETER` 的最小 Modelfile 导入，**禁止执行用户自带任意 `Modelfile`**） | `huggingface`、`modelscope`（通过短生命周期 `--rm` `--entrypoint python3` 容器下载至 `/root/.cache/model`，长驻推理容器以 `--model /root/.cache/model` + `HF_HUB_OFFLINE=1` 离线加载）、`offline`（宿主机本地模型目录以 `:ro` 只读挂载） |

### 3.3 预检硬阻断条件

以下任一条件成立时，`ops_llm_probe` 返回结构化 `blockers`，`ops_llm_plan` 直接拒绝生成计划：

1. OS、版本、架构或 Python 3 不在支持矩阵内，或未检测到 Docker CLI / 无法访问本机 `unix:///var/run/docker.sock` Docker Engine。
2. `framework = 'vllm'` 或 `accelerator = 'gpu'` 时：
   - 无 NVIDIA GPU、`nvidia-smi` 不可用/驱动版本缺失、缺少 `nvidia-container-toolkit` / Docker NVIDIA 运行时；
   - 可用显存低于声明阈值（`minVramMiB`）；
   - 当 `framework = 'vllm'` 且指定 `tensorParallelSize`（默认 `1`）时，若 `tensorParallelSize > 检测到的可用 NVIDIA GPU 数量`，直接硬阻断并说明实测 GPU 数量。
3. 受管服务目录所在挂载点可用磁盘空间不足（默认最低 `10 GiB`，或低于计划声明的 `minDiskGiB`）或 `$HOME/.opswharf-llm` 不可写。
4. 请求端口已被非本受管服务进程监听，或端口监听状态无法核对（`unknown`）。
5. 模型来源为 `offline` 时：目录不存在、不是真实目录（存在符号链接/路径穿越）、权限不安全（如全局可写），或缺少框架必需文件（vLLM 要求存在 `config.json`；Ollama 离线目录要求存在至少一个 `.gguf` 普通文件）。
6. 模型来源为远端仓库且对应固定白名单端点网络探测失败（无外网时提示改用 `offline` 离线目录或合法镜像站）。

## 4. MCP 工具契约（`ops_llm_*`）

新增 10 个工具，严格追加至 `EXPECTED_TOOL_ORDER` 末尾，不得改变既有 115 个工具的顺序、名称或模式。全部 5 个写工具同步录入 `apps/desktop/src/shared/contracts/write-tools.ts`（`WRITE_TOOLS`），确保 114 治理清单、治理 UI、审批前后策略复核与注册契约测试完全一致。

### 4.1 工具总览与读写分类

| # | 工具名 | 读写 | 需审批 | 默认高危确认 | 114 治理名 | 职责摘要 |
|---|---|---|---|---|---|---|
| 1 | `ops_llm_probe` | 只读 | 否 | — | — | 探测主机 OS、Docker、GPU/卡数/驱动/显存、`nvidia-container-toolkit`、磁盘、端口与来源连通性，按目标框架输出阻塞项与警告 |
| 2 | `ops_llm_plan` | 只读 | 否 | — | — | 校验预检与参数，生成绑定目标完整修订、框架、镜像、模型、端口、参数、哈希与 5 分钟有效期的只读部署计划 |
| 3 | `ops_llm_apply` | **写** | **是** | 生产 / 自定义镜像 | `ops_llm_apply` | 单次消费 `planId` + `planHash`，弹窗审批后拉取镜像/模型、启动服务并执行 `/v1/models` + 测试推理健康检查 |
| 4 | `ops_llm_status` | 只读 | 否 | — | — | 按 `deployId`（或服务名）读取同目标受管部署记录、历史版本、健康与恢复状态，不触发变更 |
| 5 | `ops_llm_verify` | 只读 | 否 | — | — | 对指定受管部署实时复验容器运行态、`/v1/models` 模型匹配与一次测试推理，不改写历史结论 |
| 6 | `ops_llm_logs` | 只读 | 否 | — | — | 返回受管部署容器日志行数、错误/OOM 命中数、脱敏短尾与本地证据引用，禁止返回原始未脱敏日志 |
| 7 | `ops_llm_stop` | **写** | **是** | **是**（对齐 `ops_service_action`） | `ops_llm_stop` | 单独审批后停止指定受管推理容器并回收其关联托管隧道，保留模型缓存与归档，验证停止态与端口释放 |
| 8 | `ops_llm_rollback` | **写** | **是** | **是** | `ops_llm_rollback` | 对明确指定的失败最新部署单独审批，按同目标已核验历史版本归档恢复并重新验活 |
| 9 | `ops_llm_uninstall` | **写** | **是** | **是** | `ops_llm_uninstall` | 单独审批后移除受管容器、托管隧道与受管配置；默认保留模型缓存，`purgeWeights=true` 仅清理本服务隔离缓存子目录，严禁删离线目录 |
| 10 | `ops_llm_register_provider` | **写** | **是** | **是** | `ops_llm_register_provider` | 审批后将已通过健康检查的部署一键登记为 059 自定义 OpenAI 兼容模型提供商，密钥仅加密写入本机；`activate=true` 需 `moduleAdmin` 且延迟重载 |

### 4.2 工具入参与返回契约要点

所有工具均启用 `additionalProperties: false` 严格白名单字段校验，且入口均强制校验 `signal && !signal.aborted`。**禁止模型传入连接修订（`revision`）、主机地址、SSH 凭据、原始脚本或明文 Token**：

1. **`ops_llm_probe`**
   - 入参：`connectionId`（必填）、`framework`（`'ollama' | 'vllm'`，必填）、`accelerator?`（`'auto' | 'cpu' | 'gpu'`）、`port?`（1–65535，默认 Ollama 11434 / vLLM 8000）、`modelSource?`（`'huggingface' | 'modelscope' | 'offline' | 'ollama'`）、`offlineModelDir?`（`offline` 必填，绝对路径白名单校验）、`modelCacheRoot?`（可选，默认 `$HOME/.opswharf-llm`，须在 `$HOME` 内）、`minDiskGiB?`（正整数，默认 10）、`minVramMiB?`（正整数）、`tensorParallelSize?`（正整数，默认 1，仅 vLLM 有效，校验不超过实测 GPU 数）、`hfMirror?`（仅允许内置白名单 HTTPS 源，如 `https://hf-mirror.com`）。
   - 返回：`LlmProbeReport`（含 `connectionId`、`revision`、`checkedAt`、`evidenceRef`、`host`、`docker`、`gpu`（含 `count`、逐卡名称/驱动/总显存/可用显存）、`toolkit`、`disk`、`port`、`network`、`offlineDir`、`resolvedAccelerator`、`blockers`、`warnings`、`summary`）。缺失数据用 `null` 或 `'unknown'`，不透出原始 `stdout`/`stderr`。
2. **`ops_llm_plan`**
   - 入参：`connectionId`、`serviceName`（`/^[a-z0-9][a-z0-9_-]{0,47}$/`）、`framework`（`'ollama' | 'vllm'`）、`accelerator?`、`image?`（可选，须符合固定标签或 `@sha256:` 规则，默认使用 §3.2 固定镜像）、`model`（模型标识，如 `qwen2.5:7b` 或 `Qwen/Qwen2.5-7B-Instruct`）、`servedModelName?`（**仅 vLLM 允许**；Ollama 传入则直接拒绝）、`modelSource`（`'huggingface' | 'modelscope' | 'offline' | 'ollama'`）、`offlineModelDir?`、`modelCacheRoot?`、`port`（1–65535）、`bindHost?`（一期仅允许 `'127.0.0.1'`，默认 `'127.0.0.1'`；Ollama 与 vLLM 均全面禁止 `'0.0.0.0'` 及任意非回环地址）、`hfMirror?`、`hostTokenFile?`（可选，仅 vLLM 的 `huggingface` / `modelscope` 来源允许指向目标机登录用户 `$HOME` 内既有 `0600` 普通文件，主进程与模板绝不回显内容；Ollama 私有权重不支持 `hostTokenFile`，须改用 `offline` 离线目录）、`params?`（白名单结构化参数：vLLM 允许 `tensorParallelSize`、`gpuMemoryUtilization`（0.1–0.98）、`maxModelLen`、`dtype`（`'auto' | 'float16' | 'bfloat16'`）、`quantization?`、`shmSizeGiB?`（1–16，默认 2）；Ollama 允许 `numCtx`、`keepAlive`、`numParallel`）、`startupTimeoutSec?`（整数 `60–720`，默认 `300`）、`rollbackVersion?`（可选正整数，须匹配同目标同服务已核验历史成功版本）。
   - 返回：`LlmDeployPlan`（含 `planId`、`planHash`、`expiresAt`、`connectionId`、`connectionName`、`revision`、`env`、`serviceName`、`version`、`framework`、`resolvedAccelerator`、`image`、`customImage`、`model`、`servedModelName`、`modelSource`、`port`、`bindHost`、`params`、`startupTimeoutSec`、`steps`、`changes`、`warnings`、`rollback`）。只读，不拉取镜像、不修改主机。
3. **`ops_llm_apply`**
   - 入参：`connectionId`、`planId`、`planHash`（三项均必填）。
   - 返回：`LlmDeployReceipt`（含 `planId`、`planHash`、`approvalId`、`deployId`、`serviceName`、`version`、`framework`、动作回执状态 `status`（`'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'manual_takeover'`）、部署生命周期态 `deployStatus`、`healthStatus`（`'passed' | 'failed' | 'skipped'`）、`verified`（布尔，`status === 'succeeded' && healthStatus === 'passed'`）、`verify`（`/v1/models` 与测试推理摘要、耗时 ms）、`recovery?`、`evidenceRef`、`summary`）。
4. **`ops_llm_status`**
   - 入参：`connectionId`、`deployId?`、`serviceName?`、`limit?`（1–20）。
   - 返回：受管部署记录摘要（同目标且修订校验通过；含 `deployStatus`、历史版本、健康与恢复信息、关联 059 提供商 ID 及托管隧道状态；注明历史记录不代替实时健康）。
5. **`ops_llm_verify`**
   - 入参：`connectionId`、`deployId`。
   - 返回：`LlmVerifyResult`（`deployId`、`ok`、`containerRunning`、`modelsEndpointOk`、`expectedModelPresent`、`inferenceOk`、`latencyMs`、`sampleOutputPreview`（已脱敏、上限 128 字符、标记 `untrusted: true`）、`evidenceRef`、`checkedAt`、`summary`）。不修改历史部署记录状态。
6. **`ops_llm_logs`**
   - 入参：`connectionId`、`deployId`、`tail?`（20–500，默认 100）。
   - 返回：`{ deployId, serviceName, lineCount, errorLines, oomDetected, tailSummary, evidenceRef, untrusted: true, suspicious }`；尾部文本严格经过 `sshEvidence()` 脱敏与提示注入隔离。
7. **`ops_llm_stop`**
   - 入参：`connectionId`、`deployId`。
   - 返回：`{ planId, planHash, approvalId, deployId, serviceName, status: 'succeeded' | 'manual_takeover', deployStatus: 'stopped' | 'manual_takeover', verified: boolean, portReleased: boolean, tunnelClosed: boolean, evidenceRef, summary }`（成功时严格满足 `status: 'succeeded'` + `verified: true`）。
8. **`ops_llm_rollback`**
   - 入参：`connectionId`、`deployId`（待恢复的失败最新部署）、`rollbackVersion`（目标历史已核验成功版本号）。
   - 返回：新建恢复部署的 `LlmDeployReceipt`（含 `rollbackOf`、`recovery`；原失败记录保留 `deployStatus: 'failed'` 并在 `recovery` 关联本次恢复结果，绝不改判原失败为成功）。
9. **`ops_llm_uninstall`**
   - 入参：`connectionId`、`deployId`、`purgeWeights?`（布尔，默认 `false`）。
   - 返回：`{ planId, planHash, approvalId, deployId, serviceName, status: 'succeeded' | 'manual_takeover', deployStatus: 'uninstalled' | 'manual_takeover', verified: boolean, containerRemoved: boolean, weightsPurged: boolean, tunnelClosed: boolean, linkedProviderNotice?: string, evidenceRef, summary }`（成功时严格满足 `status: 'succeeded'` + `verified: true`）。
10. **`ops_llm_register_provider`**
    - 入参：`connectionId`、`deployId`、`providerId`（匹配 059 规则 `/^[a-z0-9][a-z0-9-]{0,31}$/`，拒绝 `MODEL_PRESETS` 与 `RESERVED_PROVIDER_IDS`，且禁止覆盖非本部署管理的既有提供商）、`label?`、`endpointMode?`（一期仅允许 `'tunnel'`，默认 `'tunnel'`；全面禁止 `'direct'` 明文直连）、`localTunnelPort?`（可选指定 1024–65535，默认随机空闲回环端口）、`contextWindow?`、`maxTokens?`、`input?`（默认 `['text']`）、`activate?`（布尔，默认 `false`；为 `true` 时须具备 `moduleAdmin` 权限）。
    - 返回：`{ planId, planHash, approvalId, deployId, status: 'succeeded', deployStatus: 'succeeded', verified: true, providerId, label, modelId, baseURL, endpointMode, tunnelId?, keyConfigured: true, keyPreview, authNotice, activated: boolean, effective: 'saved' | 'next_start', summary }`（绝不返回明文 API Key；Ollama 显式附带 `authNotice` 说明服务端无鉴权；`tunnel` 模式显式附带重启后需重连隧道提示）。

## 5. 核心流程与状态机

```text
ops_llm_probe (只读预检：OS / Docker / GPU&卡数&显存 / toolkit / 磁盘 / 端口 / 白名单网络或离线目录)
   │  blockers > 0 → 直接阻断，输出阻塞项与人工处理指引
   ▼
ops_llm_plan (只读计划：绑定完整 deployTargetRevision + 参数 + planHash，5 分钟有效，startupTimeoutSec ≤ 720s)
   │  用户仅要求方案/预览 → 在此停止
   ▼
ops_llm_apply (立即消费 planId → 弹窗审批 / 生产与高危二次确认 → 复核策略含 rollback 联动与范围 → 持主机锁)
   ├─ 阶段 A：锁内复核（完整目标修订、nextVersion === plan.version、端口/目录/归档哈希）
   ├─ 阶段 B：拉取镜像与模型（子进程抑制进度流防 256 KiB 截断；私有 Token 以 :ro 只读直挂 --rm 临时容器，用完即毁）
   ├─ 阶段 C：同服务安全切换（快照旧容器 → 停旧并改名 -prev 释放端口/显存 → 启新受管容器，带固定标签与安全加固）
   ├─ 阶段 D：健康检查（轮询 127.0.0.1:<port>/v1/models 核对模型 + 1 次最小测试推理）
   │     ├─ 均通过 → 清理 -prev → status=succeeded, deployStatus=succeeded, healthStatus=passed, verified=true
   │     ├─ 明确失败 → 清理失败新容器与孤儿密钥；若已授权 rollbackVersion 且未取消 → 锁内恢复已核验历史版本并复验（原部署仍记 failed）
   │     └─ 取消 / 超时 / 断连 / 回执不完整 → status=manual_takeover，保留现场与密钥供人工核对，禁止自动重放写入
   ▼
后续受控运维：ops_llm_status / ops_llm_verify / ops_llm_logs / ops_llm_stop / ops_llm_rollback / ops_llm_uninstall / ops_llm_register_provider
```

关键流转与防漂移规则：

1. **只读与草稿硬守卫**：当任务处于 `read_only` / `draft` 模式或 `taskWriteBlock()` 非空时，5 个写工具在解析参数与弹审批前即被拒绝并记一条 `approval: 'denied'` 审计。
2. **计划单次消费与策略联动**：`ops_llm_apply` 在弹出审批窗**之前**即删除内存 `planId`，防止并发重复消费；若计划包含 `rollbackVersion`，审批前、审批返回后及锁内均复核 `!isWriteToolDenied(policy, 'ops_llm_apply') && !isWriteToolDenied(policy, 'ops_llm_rollback')`。
3. **版本并发与 TOCTOU 防护**：`ops_llm_apply` 在 `withDeploymentLock` 内强校验 `nextVersion === plan.version` 与完整 `deployTargetRevision(connection)`；`ops_llm_stop`、`ops_llm_rollback`、`ops_llm_uninstall`、`ops_llm_register_provider` 均在锁内二次核验远端容器归属标签、`deployStatus` 与 `specHash`，防审批等待期状态漂移。
4. **回滚严格前置条件**：`ops_llm_rollback` 仅允许针对同连接、同修订、最新版本号（`nextVersion === source.version + 1`）、状态为 `failed` 且尚未恢复（`source.recovery?.status !== 'rolled_back'`）的部署，恢复至同目标同服务已健康验收通过（`status === 'succeeded' && healthStatus === 'passed'`）且归档 `specHash` 完全一致的历史版本。
5. **动作回执状态 vs 生命周期态解耦**：为满足 116 终态验收（`acp-outcome.ts`）与 114 审计成功判定（`context.ts`），所有受控写工具的动作回执字段 `status` 统一仅取 `'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'manual_takeover'`，资源生命周期态独立由 `deployStatus` 表达；`stop`/`uninstall`/`register_provider` 成功时返回 `status: 'succeeded'` + `verified: true`。
6. **中断与重启恢复**：应用重启时将本地持久化的 `running` 记录收敛为 `deployStatus: 'interrupted'` + `manual_takeover`，不自动续跑或重放。

## 6. 数据模型与持久化契约

在 `apps/desktop/src/shared/contracts/llm-deploy.ts` 定义共享类型，并由 `apps/desktop/src/shared/api.ts` 统一导出（不改动任何现有导出类型）：

- `LlmFramework = 'ollama' | 'vllm'`
- `LlmAccelerator = 'auto' | 'cpu' | 'gpu'`
- `LlmModelSource = 'huggingface' | 'modelscope' | 'offline' | 'ollama'`
- `LlmActionStatus = 'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'manual_takeover'`
- `LlmDeployStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'manual_takeover' | 'stopped' | 'uninstalled'`
- `LlmProbeReport`、`LlmDeployPlan`、`LlmDeployRecord`、`LlmDeployReceipt`、`LlmVerifyResult`、`LlmLogsSummary`、`LlmStopReceipt`、`LlmUninstallReceipt`、`LlmRegisterProviderReceipt`

本地持久化（`userData` 下）：

- 部署记录：`userData/llm-deployments.json`（原子写 + 串行队列，最多保留 200 条；含 `targetRevision`、`specHash`、`linkedProviderId?`、`managedTunnelId?`；**严禁存储任何 Token 或 API Key**）。
- 版本归档：`userData/llm-deploy-versions/<connectionId>/<serviceName>/v<N>.json`（权限 `0600`，按服务滚动保留最近 5 版，记录规范化规格与 `specHash` 用于回滚核验，同样不含明文密钥）。
- vLLM 受管端点密钥：主进程生成的随机 API Key 强制带固定前缀 `sk-ow-<base64url>`，仅通过 `safeStorage` 存为 `llm:deploy:<deployId>`。若 `ops_llm_apply` 确认失败（非 `manual_takeover`），立即删除该孤儿密钥；`ops_llm_uninstall` 成功时同步清除。接入 059 时由主进程直接读取并写入 `ai:provider:<providerId>`，全程不经模型上下文、渲染层或日志文件。

## 7. 安全红线与治理边界

1. **默认拒绝与任务 Scope**：全部 10 个工具入口先经 `assertInScope` + `scopeRevision` + `signal && !signal.aborted` 核验；未授权连接、修订过期、取消信号触发均零执行并留审计。
2. **两阶段审批与高危/生产二次确认**：全部 5 个写工具弹出 116 统一审批弹窗，展示目标名称/环境、计划编号、计划哈希、框架、镜像、模型、端口/绑定地址、影响面与恢复方式；生产环境（`env === 'prod'`）以及 `ops_llm_stop`、`ops_llm_rollback`、`ops_llm_uninstall`、`ops_llm_register_provider`、非默认自定义 `image` 一律设置 `highRisk: true` 强制二次确认；一期所有框架统一强制 `bindHost='127.0.0.1'`，全面禁止 `0.0.0.0` 明文暴露。
3. **固定 Python 模板与 POSIX 转义**：远端操作全部收敛在 `apps/desktop/src/main/connectors/llm-deploy.py`，经 `sshDeploymentExecutor` 使用 `posixQuote` 调用 `/usr/bin/python3 -I -c <program>`，业务参数经 stdin JSON 传入；Python 内部全量 `subprocess.run(argv, shell=False)`，严禁命令拼接。
4. **容器安全加固**：受管容器禁止 `--privileged`、`--network=host`、挂载 `/var/run/docker.sock` 或宿主机根/系统目录（`/`、`/etc`、`/root`）；启用 `--security-opt no-new-privileges:true`；离线目录强制 `:ro`；vLLM 设置受控 `--shm-size`（默认 `2g`）。
5. **凭据零泄露与信任边界声明**：
   - `HF_TOKEN`、`MODELSCOPE_API_TOKEN`、`VLLM_API_KEY` 严禁作为 MCP 工具明文参数传入，严禁写入日志、审计 JSONL、错误信息、归档文件、提交或对话消息。
   - **私有仓库 Token**：禁止通过宿主机 `--env-file` 或 `-e` 传递；仅允许引用目标机 `$HOME` 既有普通文件（模板按 `O_NOFOLLOW`、非软链、属主匹配、权限严格 `0600`、大小 `≤ 4 KiB` 校验），以 `:ro` 只读直挂进短生命周期 `--rm` 拉取容器（HF 通过 `HF_TOKEN_PATH=/run/secrets/hf_token` 读取；ModelScope 在容器内直接读 `/run/secrets/ms_token` 进内存），拉取完毕即销毁临时容器，长驻推理容器绝不挂载。
   - **vLLM 鉴权密钥**：禁止通过 CLI `--api-key` 传参（防止 `ps aux` 暴露）；通过环境变量 `VLLM_API_KEY`（或容器内入口脚本读只读密钥文件）注入；本规格如实声明：宿主机 root 及拥有 Docker daemon 访问权限的主体可通过 `docker inspect` 读取运行中容器的环境变量，此为单机 Docker 信任边界，但 OpsWharf 本机落盘、审计、日志与对话均保证零明文。
   - **脱敏加固**：`context.ts` 中 `ops_llm_*` 全工具审计 `args` 先清空为 `'{}'`；`mask.ts` 与 `ssh-evidence.ts` 同步增加 `hf_`、`ms-`、`sk-ow-` 独立正则。
6. **容器归属与缓存隔离**：
   - 容器命名固定为 `opswharf-llm-<serviceName>`，并强制打 5 项标签：`opswharf.managed=llm-deploy`、`opswharf.llm.service`、`opswharf.llm.deploy_id`、`opswharf.llm.framework`、`opswharf.llm.version`。
   - 模型缓存强制按 `$HOME/.opswharf-llm/services/<serviceName>/` 隔离；`purgeWeights=true` 仅允许删除校验归属且无其他受管容器引用的本服务子目录，**严禁删除任何 `offlineModelDir`**。
7. **结果未知转人工**：SSH 断连、超时、取消、回执截断或 JSON 解析失败时统一收敛为 `manual_takeover`，输出最后阶段与人工核对指引，绝不自动重放写入。

## 8. 界面与交互约束

- **无新页面**：复用现有 Agent 对话流、116 共用审批弹窗、Agent 任务进度卡（`agentTask:event`）、AI 治理弹窗（`WRITE_TOOLS` 写工具独立开关）与「设置 → AI 助手」（059 自定义提供商卡片）。
- **任务进度卡展示**：沿用现有 ACP `todo_write` / `tool_call` / `tool_result` / `approval` 事件链路，展示预检、计划、审批、部署与验证各阶段摘要与失败证据；不透出未脱敏日志或思考原文。
- **059 接入交互**：默认只登记不激活，命中当前活跃提供商更新时通过延迟重载（`deferModelReload()`）避免打断正在进行的 Agent 回复；需激活时须满足 `moduleAdmin` 并经高危审批。
- **不向 Copilot 开放**：Copilot 仍无工具。

## 9. 验收标准

### 9.1 本地自动化与隔离验收（阶段二必达）

1. **契约与治理一致性**：`registry.test.ts`（总工具 `115 → 125`，`llmDeploy: 10`）、`tool-contract.test.ts`（前 115 项既有工具顺序与哈希零变化）、`deployment-governance.test.ts`（写工具 `35 → 40`）全部通过；5 个写工具可独立禁用，且 `ops_llm_apply` 含 `rollbackVersion` 时禁用 `ops_llm_rollback` 同步阻断。
2. **116 终态与审计契约**：5 个写工具全部纳入 `acp-outcome.ts` 终态验收（`apply`/`rollback` 强校验 `healthStatus === 'passed' && !recovery`；`stop`/`uninstall`/`register_provider` 返回 `status === 'succeeded' && verified === true`），`ops_llm_verify` 纳入 `failedProbe` 与 `acp-outcome` 失败判定，`ops_llm_plan` 仅记 `{ planId, planHash }`。
3. **预检与阻断单测**：覆盖支持矩阵（无 Compose v2 硬阻断）、Ollama CPU/GPU/auto、Ollama 与 vLLM 均拒绝 `0.0.0.0`/非回环绑定与 `endpointMode='direct'`、Ollama 拒绝 `servedModelName`、vLLM 无 GPU 硬阻断、多卡 `tensorParallelSize > GPU 数` 硬阻断、缺 `nvidia-container-toolkit` 阻断、磁盘不足、端口占用、离线目录软链/缺文件阻断、自定义镜像 `:latest` 拒绝。
4. **审批、并发与切换安全单测**：覆盖未授权目标零执行、只读/草稿零执行、`signal.aborted` 拒绝、计划 5 分钟过期/哈希不匹配/完整修订变化/并发 `nextVersion` 冲突拒绝、单次消费防重放、`withDeploymentLock` 互斥、4 直接写工具锁内二次核验防 TOCTOU、升级/回滚切换失败恢复、孤儿密钥清理、超时/取消/断连转 `manual_takeover` 不重放、`purgeWeights=true` 绝不删 `offlineModelDir`。
5. **Python 模板离线校验脚本**：使用假 `docker` / `nvidia-smi` / `ss` / 本地 HTTP Mock（`/v1/models` + `/v1/chat/completions`）离线验证 `llm-deploy.py` 全部动作、`:ro` 只读 Token 挂载、容器安全参数、以及子进程产生 `> 256 KiB` 模拟拉取输出时 `stdout` 仍保持 `≤ 32 KiB` 单行 JSON 不触发截断。
6. **059 接入、托管隧道与密钥零泄露单测**：覆盖 `saveManagedProvider` 更新已激活提供商时不调用同步 `stopIfRunning()` 而走 `deferModelReload()`、禁止覆盖非受管提供商、`activate=true` 校验 `moduleAdmin`、托管隧道修订校验与 `stop`/`uninstall` 同步回收、以及审计 JSONL / 日志 / 错误 / 归档检索不到 `hf_` / `ms-` / `sk-ow-` canary 凭据。
7. **工程门禁**：`npm run typecheck`、非集成全量单测与隔离构建全部通过。

### 9.2 真机与 GPU 联调项（无真实 GPU 测试机，明确标注「待联调」）

以下项在缺乏真实 NVIDIA GPU Linux 主机时**明确标为「待联调」**，不得以模拟测试冒充真机通过，留待具备真机环境后由研发与「船检」在 `test-report.md` 联合记录证据：

- **[待联调-1]** 真实 Linux CPU 主机上 Ollama Docker 部署、模型拉取（Ollama/HF/ModelScope/离线 GGUF）、`/v1/models` + 测试推理及托管隧道接入 059 端到端验证。
- **[待联调-2]** 真实 NVIDIA GPU Linux 主机（含驱动与 `nvidia-container-toolkit`）上 vLLM Docker 部署（含多卡参数、显存预检）、`/v1/models` + 测试推理、停止/回滚/卸载及 059 接入端到端验证。
- **[待联调-3]** 真实 SSH 断连 / 中途取消 / OOM 启动失败场景下的容器现场状态核对与人工接管演练。
- **[待联调-4]** 真实桌面会话下 Agent 多轮自然语言编排、生产/高危二次确认弹窗、任务进度卡与 AI 治理开关完整交互走查。

## 10. 关键架构决策（已按「灯塔」评审拍板收敛，零契约破坏、零安全例外）

| # | 议题 | 已收敛实施方案 |
|---|---|---|
| Q1 | 059 自定义提供商 API Key 必填限制 | 保持 059 IPC 与 `ai-models.json` 契约零改动：vLLM 由主进程生成 `sk-ow-` 前缀随机高熵 Key 加密存入 `safeStorage`；Ollama 写入无敏感含义的本机占位 Key（`ollama-local`），并在审批弹层与回执摘要中显式说明 Ollama 服务端默认无鉴权。 |
| Q2 | Ollama 部署形态 | 一期 Ollama 与 vLLM 统一采用受管 Docker 单容器形态（`ollama/ollama:0.5.7` / `vllm/vllm-openai:v0.7.3`），复用 106 底座与容器标签隔离，不做宿主机原生 systemd Ollama 安装或接管。 |
| Q3 | 私有模型仓库 Token 传递 | 公开模型与离线目录免 Token；私有 HF/ModelScope 模型仅允许引用远端 `$HOME` 既有 `0600` 普通文件，经 `O_NOFOLLOW` 等校验后以 `:ro` 只读直挂进短生命周期 `--rm` 拉取容器（严禁 `--env-file` / `-e`），长驻推理容器绝不挂载。 |
| Q4 | 059 接入后的网络可达性与端口绑定 | 一期默认且**仅开放 `bindHost='127.0.0.1'` + 主进程级托管 SSH 隧道（`endpointMode='tunnel'`）**，Ollama 与 vLLM 均**全面禁止 `0.0.0.0` 明文直连**，不引入安全例外；并在审批弹窗与回执摘要中明确声明托管隧道随应用重启断开需重连。 |
| Q5 | 大模型权重拉取超时与 15 分钟任务预算 | 一期同步等待 `startupTimeoutSec` 上限严格收紧至 `≤ 720s`（不改 116 全局 15 分钟预算）；大权重与弱网场景引导使用 `offline` 离线目录或预拉镜像；超时严格收敛为 `manual_takeover` 并通过 `ops_llm_status` 核查现场，不自动重放。 |
