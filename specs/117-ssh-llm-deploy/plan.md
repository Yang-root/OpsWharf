# 117 实施计划（117-ssh-llm-deploy）

## 1. 总体架构与分层映射

严格遵循 `View → Controller → Service → Model → Connector` 分层约束；渲染层不直连数据库/SSH，所有桌面交互复用现有 preload 暴露的 IPC 通道（`ai:*`、`agentTask:*`），本期**不新增 IPC 通道、不新增页面**。

```text
[View / 现有组件]
  Agent 对话面板 / 116 审批弹窗 / 任务进度卡 / AI 治理弹窗 / 设置→AI助手(059)
        │  复用既有 preload IPC（ai:*, agentTask:*）
        ▼
[Controller / 现有]
  ai.controller.ts / agent-task.controller.ts
        │
        ▼
[AI 运行时 & MCP 工具层]
  ai/mcp/registry.ts (+10 ops_llm_* 工具，追加于末尾，115 → 125)
  ai/mcp/tools/llm-deploy.tools.ts (新建)
  ai/mcp/tools/context.ts (审计入参清空 + receiptWrites + _plan + failedProbe)
  ai/agent-task/acp-outcome.ts (deploymentActions + healthStatus/recovery + ops_llm_verify 强校验)
  ai/agent-task/acp-cycle.ts (repeatable 精确追加 ops_llm_probe/status/verify)
  ai/cross-module.ts (意图路由、ACTION_VERB/readOnlyLocked/planOnly 补齐与顺序修正)
        │
        ▼
[Service 层]
  services/llm-deploy.service.ts (新建：预检/计划/审批执行/复验/日志/停止/回滚/卸载/059 接入)
  services/llm-deploy.model.ts (新建：纯函数参数校验、矩阵评估、哈希与计划文本生成)
  复用与最小内部扩展：
    - deploy.service.ts (deployTargetRevision)
    - deployment-lock.ts (withDeploymentLock)
    - ssh.service.ts (resolveSshTarget)
    - ssh-evidence.ts & ai/mask.ts (脱敏正则扩展 hf_ / ms- / sk-ow-)
    - ai-model-settings.service.ts (新增内部受控方法 saveManagedProvider，不改 059 IPC/存储契约)
    - tunnel.service.ts (新增主进程级托管隧道扩展，不耦合 BrowserWindow.webContents.id)
        │
        ▼
[Model 层]
  models/llm-deploy.repository.ts (新建：原子持久化、版本归档、启动中断恢复)
  复用：secret.store.ts (safeStorage 加密存储 vLLM 端点密钥与 059 提供商密钥)
        │
        ▼
[Connector 层]
  connectors/llm-deploy.py (新建：固定 Linux Python 模板，stdin JSON，无 shell，单行 ≤ 32 KiB 回执)
  connectors/llm-deploy.connector.ts (新建：调用 sshDeploymentExecutor 封装与严格回执解析)
  复用：deployment-executor.ts (posixQuote / 超时 / 取消)、ssh.connector.ts
```

## 2. 强制复用模块与既有代码联动清单

阶段二编码时，以下既有文件按精确范围联动更新（不破坏既有行为与对外契约）：

| 复用机制 | 既有文件路径 | 精确联动改动点 |
|---|---|---|
| 106 目标修订指纹 | `apps/desktop/src/main/services/deploy.service.ts` | 复用 `deployTargetRevision(connection)` 绑定完整连接修订（`id/type/host/port/username/hostKeyFingerprint/updatedAt`）；不改 `ops_env_probe` 与 `ops_deploy_*` 既有行为 |
| 109 执行器与脱敏 | `apps/desktop/src/main/connectors/deployment-executor.ts`<br>`apps/desktop/src/main/services/ssh-evidence.ts`<br>`apps/desktop/src/main/ai/mask.ts` | 复用 `sshDeploymentExecutor(client).run('/usr/bin/python3', ['-I', '-c', program], ...)` 的 `posixQuote` / 超时 / 取消；在 `mask.ts` 与 `ssh-evidence.ts` 追加 `hf_[A-Za-z0-9]{16,}`、`ms-[A-Za-z0-9_-]{16,}`、`sk-ow-[A-Za-z0-9_-]{16,}` 独立脱敏正则 |
| 109/114 主机锁与限流 | `apps/desktop/src/main/services/deployment-lock.ts`<br>`apps/desktop/src/main/services/operation-limits.ts` | 全部 5 个写操作共用 `withDeploymentLock(connectionId, ...)`；`registry.ts` 自动经 `AgentToolGate` 实施写互斥与 90 次/分钟限流 |
| 114 写工具治理清单 | `apps/desktop/src/shared/contracts/write-tools.ts`<br>`apps/desktop/src/main/ai/governance.model.ts` | 在 `WRITE_TOOLS` 追加 5 个写工具（`ops_llm_apply`、`ops_llm_stop`、`ops_llm_rollback`、`ops_llm_uninstall`、`ops_llm_register_provider`），总写工具数 `35 → 40`；治理 UI 与主进程自动共享 |
| MCP 注册表 | `apps/desktop/src/main/ai/mcp/registry.ts` | 追加 `{ domain: 'llmDeploy', create: createLlmDeployTools }` 至 `DOMAIN_FACTORIES`，在 `EXPECTED_TOOL_ORDER` 末尾追加 10 个 `ops_llm_*` 工具（总工具数 `115 → 125`，前 115 项零改动） |
| 114 审计与回执脱敏 | `apps/desktop/src/main/ai/mcp/tools/context.ts` | 1）5 个写工具加入 `receiptWrites`（满足 `context.ts:258` 成功判定：`status === 'succeeded' && verified !== false`）；<br>2）`guarded()` 行 197 匹配 `name.startsWith('ops_llm_')` 先清空原始入参为 `'{}'`；<br>3）行 202 将 `ops_llm_plan` 加入 `_plan` 审计分支，仅记录 `{ planId, planHash }`；<br>4）行 207 将 `ops_llm_verify` 加入 `failedProbe` 分支（`outcome?.ok === false` 时记 `status: 'error'`） |
| 116 审批绑定与终态核验 | `apps/desktop/src/main/ai/engine.ts`<br>`apps/desktop/src/main/ai/agent-task/acp-outcome.ts`<br>`apps/desktop/src/main/ai/agent-task/acp-cycle.ts` | 1）全部写工具统一走 `options.requestApproval({ connectionId, kind: 'execute', deploymentApprovalId, deploymentEnv, highRisk, title, detail })`，返回回执关联 `planId`/`planHash`/`approvalId`；<br>2）`acp-outcome.ts`：5 个写工具加入 `deploymentActions`（行 65 强校验 `status === 'succeeded'`）；行 51–54 将 `ops_llm_verify` 纳入 `data.ok !== true` 失败判定，将 `ops_llm_apply` / `ops_llm_rollback` 纳入 `data.healthStatus !== 'passed' || data.recovery` 强校验；<br>3）`acp-cycle.ts`：`repeatable` 集合精确追加 `ops_llm_probe`、`ops_llm_status`、`ops_llm_verify`（不加入 `ops_llm_logs`） |
| 意图路由与任务约定 | `apps/desktop/src/main/ai/cross-module.ts` | 1）`ACTION_VERB` 补 `卸载`；<br>2）`readOnlyLocked` 补 `不要卸载\|先不卸载\|不要接入\|暂不接入`；<br>3）`planOnly` 补 `Ollama\|vLLM\|大模型`；<br>4）`RELEASE_PATTERN` 与 `EXPLICIT_ACTION_PATTERNS` 补 `Ollama\|vLLM\|大模型\|推理服务`；<br>5）调整 `analyzeAgentIntent` 中含「模型设置」分支与 `RELEASE_PATTERN` 顺序，确保含大模型部署/接入语境的请求优先落入 `release` 领域；<br>6）在 `release` 提示段补充 `ops_llm_*` 预检→计划→审批→验证→接入纪律 |
| 059 多模型接入（内部扩展） | `apps/desktop/src/main/services/ai-model-settings.service.ts` | 新增内部受控方法 `saveManagedProvider(input, options)`（不改动现有 `ai:models:*` IPC 与 `ai-models.json` 契约）：<br>1）校验拒绝 `MODEL_PRESETS` / `RESERVED_PROVIDER_IDS`；<br>2）校验禁止静默覆盖非本受管部署（未在 `allowOverwriteProviderId` 允许）的既有提供商；<br>3）更新命中当前 `active.providerId === providerId` 时改走 `aiEngine.deferModelReload()`，严禁同步 `stopIfRunning()` 中断当前 Agent 会话；<br>4）需要 `activate: true` 时校验 `moduleAdmin` 并复用既有 `activate(..., guard)`（同样走 `deferModelReload()`） |
| 托管 SSH 隧道扩展 | `apps/desktop/src/main/services/tunnel.service.ts` | 新增主进程级托管隧道方法 `openManagedTunnel({ connectionId, expectedRevision, remoteHost, remotePort, localPort? })` 与 `closeManagedTunnel(tunnelId)`：使用内部独立标识而非 `BrowserWindow.webContents.id`，调用 `resolveSshTarget(connectionId, expectedRevision)` 校验修订，仅监听 `127.0.0.1`，在 `ops_llm_stop`、`ops_llm_uninstall` 与应用退出 `closeAllTunnels()` 时同步回收 |
| 共享类型与启动恢复 | `apps/desktop/src/shared/api.ts`<br>`apps/desktop/src/main/index.ts` | `shared/api.ts` 导出 `contracts/llm-deploy`；应用单例启动阶段调用 `recoverInterruptedLlmDeployments()` 将残留 `running` 记录收敛为 `interrupted` + `manual_takeover` |

## 3. 新增文件清单（阶段二交付范围）

| 文件路径 | 层级 | 职责 |
|---|---|---|
| `apps/desktop/src/shared/contracts/llm-deploy.ts` | Shared | `ops_llm_*` 共享类型定义（预检、计划、记录、动作状态 vs 生命周期状态、回执、验证与日志摘要） |
| `apps/desktop/src/main/connectors/llm-deploy.py` | Connector | 固定 Linux Python 模板：预检、隔离拉取、受管容器切换启停卸载、`/v1/models` + 测试推理健康检查、日志脱敏 |
| `apps/desktop/src/main/connectors/llm-deploy.connector.ts` | Connector | 封装 `sshDeploymentExecutor` 调用 `llm-deploy.py`、超时与 32 KiB 回执字节上限保护、严格 JSON 校验与错误归一 |
| `apps/desktop/src/main/models/llm-deploy.repository.ts` | Model | `userData/llm-deployments.json` 原子串行持久化、版本归档 `v<N>.json`（`0600`，零密钥）、启动中断恢复 |
| `apps/desktop/src/main/services/llm-deploy.model.ts` | Service (Pure) | 严格参数白名单校验、默认固定镜像常量、OS/GPU/多卡矩阵评估、计划哈希与审批预览文本生成 |
| `apps/desktop/src/main/services/llm-deploy.service.ts` | Service | 短期计划池（TTL 5m、上限 32、单次消费）、主机锁、版本与 TOCTOU 二次核验、回滚、孤儿密钥清理、059 与托管隧道编排 |
| `apps/desktop/src/main/ai/mcp/tools/llm-deploy.tools.ts` | MCP Tool | 注册 10 个 `ops_llm_*` 工具，统一 `signal && !signal.aborted`、`guarded`/`guardedWrite`、`rollback` 策略联动与高危标记 |
| `apps/desktop/src/main/services/llm-deploy.model.test.ts` | Test | 参数校验、GPU/多卡阻断、Ollama 与 vLLM 均禁 `0.0.0.0`/`direct`、Ollama 禁 `servedModelName`、自定义镜像规则与哈希单测 |
| `apps/desktop/src/main/services/llm-deploy.service.test.ts` | Test | 单次消费、修订/版本并发冲突、TOCTOU 核验、回滚与策略联动、孤儿密钥清理、未知转人工、059 延迟重载与托管隧道回收、密钥零泄露单测 |
| `apps/desktop/src/main/ai/mcp/llm-deploy-tool.test.ts` | Test | 10 工具契约、只读/草稿阻断、114 写策略禁用、`acp-outcome` 终态验收、`context.ts` 审计脱敏与 `failedProbe` 单测 |
| `apps/desktop/src/main/connectors/llm-deploy.py.test.ts` | Test | 离线模板校验测试：Mock `docker`/`nvidia-smi`/`ss` + 本地 HTTP 服务验证全动作、`:ro` Token 挂载、容器加固参数、`purgeWeights` 隔离与 `>256 KiB` 子进程输出防截断 |

## 4. 关键技术设计细节

### 4.1 固定 Python 模板 `llm-deploy.py` 协议、容器安全与切换逻辑

- **输入与输出约束**：
  - 仅从 `sys.stdin` 读取单份 JSON `{ action, spec, expected?, runtimeSecret? }`；绝不经 CLI `argv` 传入业务参数或密钥。
  - **防 256 KiB 截断硬规则**：执行 `docker pull`、`ollama pull`、ModelScope/HF 拉取等可能产生大量进度输出的子进程时，一律将子进程 `stdout=subprocess.DEVNULL`、`stderr=subprocess.PIPE`（内部滚动截取末尾 `≤ 2 KiB` 脱敏错误线索），**严禁把子进程输出透传到 Python 的 `stdout`/`stderr`**；`llm-deploy.py` 结束时仅向 `stdout` 输出单行结构化 JSON 回执且严格限制 `≤ 32 KiB`，避免触发 `ssh.connector.ts` 的 `SCRIPT_OUTPUT_LIMIT`（256 KiB）截断。
- **动作枚举**：严格限定为 `probe`、`pull_and_start`、`verify`、`logs`、`stop`、`uninstall` 六个固定分支，拒绝未知 `action`。
- **路径与文件防护**：
  - `modelCacheRoot` 默认 `$HOME/.opswharf-llm`，单服务隔离目录固定为 `<modelCacheRoot>/services/<serviceName>/`（Ollama 数据卷子目录 `.../ollama` 挂载至 `/root/.ollama`；vLLM 缓存子目录 `.../cache`）。
  - 所有路径须为绝对路径、拒绝 `..` 与控制字符、经 `lstat` + `realpath` 拒绝符号链接穿越与全局可写（`mode & 0o002`）目录。
  - `hostTokenFile` 仅允许位于登录用户 `$HOME` 内、经 `O_NOFOLLOW` 验证为普通文件、属主匹配当前 UID、权限严格 `0600`、大小 `≤ 4 KiB`。
- **容器命名、标签与安全加固**：
  - 固定容器名：`opswharf-llm-<serviceName>`；升级/回滚过渡期旧容器临时重命名为 `opswharf-llm-<serviceName>-prev`。
  - 固定 5 项归属标签：`opswharf.managed=llm-deploy`、`opswharf.llm.service=<serviceName>`、`opswharf.llm.deploy_id=<deployId>`、`opswharf.llm.framework=<framework>`、`opswharf.llm.version=<version>`。
  - **容器安全基线**：严禁 `--privileged`、`--network=host`、挂载 `/var/run/docker.sock` 或宿主机根目录/系统目录；统一附加 `--security-opt no-new-privileges:true`；离线模型目录强制 `:ro` 只读挂载；vLLM 显式配置 `--shm-size <shmSizeGiB>g`（默认 `2g`）。
- **同服务升级 / 回滚过渡协议**：
  1. **核验与快照**：校验现有容器（若存在）确为 `opswharf.managed=llm-deploy` 且属于同 `serviceName`；拉取新镜像与模型权重（此时旧容器尚未停止，若拉取失败直接中止，服务零中断）。
  2. **切换释放资源**：将原受管容器停止并重命名为 `opswharf-llm-<serviceName>-prev`，释放绑定端口与 GPU 显存。
  3. **启新与健康验收**：以 `opswharf-llm-<serviceName>` 启动新容器，在 `startupTimeoutSec`（`≤ 720s`）内执行 `/v1/models` + 测试推理双段验证。
  4. **收口或恢复**：
     - 验收通过 → 删除 `-prev` 旧容器，返回 `status: 'succeeded', healthStatus: 'passed'`。
     - 验收明确失败 → 停止并删除失败新容器；若本次已授权 `rollbackVersion` 且未取消，则按归档重命名/拉起旧容器并执行健康复验；若未授权回滚，返回明确失败与恢复指引。
     - 取消 / 超时 / 断连 → 保留现场返回 `manual_takeover`，禁止自动重放。
- **Ollama 远端拉取与离线 GGUF 导入边界**：
  - 公开 `modelscope` / `huggingface` 来源直接走 Ollama 0.5+ 原生 `ollama pull modelscope.cn/<model>` 与 `ollama pull hf.co/<model>`（已有对应前缀时不重复拼接）；Ollama 私有权重不支持传入 `hostTokenFile`，须改用 `offline` 离线目录。
  - 仅在 `modelSource='offline'` 扫描验证过的 `.gguf` 文件，由 Python 模板生成仅含 `FROM /offline/<safe-filename>.gguf` 及白名单 `PARAMETER` 行（如 `num_ctx`）的最小受控 `Modelfile`，通过 `ollama create <model> -f -` 导入；**严禁读取或执行用户自带任意 `Modelfile`**。
- **固定白名单网络探测**：`probe` 仅对内置枚举主机（`registry-1.docker.io`、`huggingface.co`、`hf-mirror.com`、`modelscope.cn`、`registry.ollama.ai`）执行 5 秒超时只读探测，绝不接受任意 URL（防 SSRF）。

### 4.2 凭据零落盘、信任边界与异常清理

1. **私有模型仓库 Token（仅 vLLM 的 HF / ModelScope 来源）**：
   - **严禁**通过宿主机 `--env-file` 或 `-e <TOKEN>` 传给 `docker run`；Ollama 私有权重不支持 `hostTokenFile`（请改用 `offline` 离线目录）。
   - 短生命周期拉取容器（`docker run --rm --entrypoint python3`）直接只读挂载远端已校验的 `0600` token 文件并将权重下载至 `/root/.cache/model`：
     - HuggingFace：`-v <hostTokenFile>:/run/secrets/hf_token:ro` + `-e HF_TOKEN_PATH=/run/secrets/hf_token`；
     - ModelScope：`-v <hostTokenFile>:/run/secrets/ms_token:ro`，拉取容器内固定入口脚本读取 `/run/secrets/ms_token` 至进程内存调用下载后立即退出销毁。
   - 长驻推理容器**绝不挂载**任何仓库 token 文件，统一以 `--model /root/.cache/model` + `HF_HUB_OFFLINE=1` 离线加载已下载权重。
2. **vLLM 端点 API Key**：
   - 主进程生成 `sk-ow-<24字节base64url>`，立即经 `safeStorage` 加密存为 `llm:deploy:<deployId>`。
   - **严禁**通过 CLI `--api-key` 传参；通过环境变量 `VLLM_API_KEY`（由 Python 模板经 stdin 传入进程内存注入容器，不写入 `docker-compose.yml`、宿主机持久化文件或本地归档）。如实说明远端 Docker daemon 信任边界（宿主机 root `docker inspect` 可见容器运行态 env）。
   - **孤儿密钥清理**：当 `ops_llm_apply` 确认失败且终态非 `manual_takeover`（含前置校验拒绝、拉取失败、回滚收口）时，主进程立即 `removeSecret('llm:deploy:' + deployId)`；`ops_llm_uninstall` 成功时同步清除。
3. **脱敏加固**：
   - `mask.ts` 与 `ssh-evidence.ts` 同步补充 `hf_[A-Za-z0-9]{16,}`、`ms-[A-Za-z0-9_-]{16,}`、`sk-ow-[A-Za-z0-9_-]{16,}` 独立正则。
   - `logs` 与 `verify` 输出经 `sshEvidence()` 脱敏并标记 `untrusted: true`。

### 4.3 计划哈希、单次审批、并发锁与 TOCTOU 保护

- **短期计划池**：内存 `Map<planId, StoredLlmPlan>`，TTL 5 分钟、最大容量 32、定时器 `.unref()`。
- **计划哈希**：`sha256(JSON.stringify({ planWithoutHash, targetRevision: deployTargetRevision(connection), normalizedSpec }))`。
- **单次消费与策略联动**：`ops_llm_apply` 校验后**立即 `plans.delete(planId)`**；若含 `rollbackVersion`，审批前、审批后及锁内均复核 `!isWriteToolDenied(policy, 'ops_llm_apply') && !isWriteToolDenied(policy, 'ops_llm_rollback')`。
- **锁内并发与漂移校验**：
  - `ops_llm_apply` 持 `withDeploymentLock(connectionId)` 后再次核对 `deployTargetRevision(connection)` 与 `nextVersion === plan.version`。
  - `ops_llm_stop` / `ops_llm_rollback` / `ops_llm_uninstall` / `ops_llm_register_provider` 持锁后二次校验目标修订、最新记录状态、远端容器归属标签与 `specHash`，防止审批等待期间状态漂移（TOCTOU）。
  - `ops_llm_rollback` 严格核对：`source.deployStatus === 'failed'`、`source.recovery?.status !== 'rolled_back'`、`source.targetRevision === revision`、`nextVersion === source.version + 1`、`prior.deployStatus === 'succeeded' && prior.healthStatus === 'passed'` 及归档 `specHash` 一致。

### 4.4 健康检查与 116 终态收敛

- **两段式健康检查（必选）**：
  1. 在 `startupTimeoutSec`（`60–720s`）内每 3 秒轮询目标机 `http://127.0.0.1:<port>/v1/models`（vLLM 携带 `Authorization: Bearer <VLLM_API_KEY>`），核对 HTTP 200 与预期模型名存在。
  2. 发送 1 次最小测试推理 `POST http://127.0.0.1:<port>/v1/chat/completions`（`max_tokens: 8, temperature: 0, stream: false`），核对 HTTP 200 与非空文本响应，记录 `latencyMs`。
- **动作回执与资源态映射**：
  - `ops_llm_apply` / `ops_llm_rollback`：双段通过 → `status: 'succeeded', deployStatus: 'succeeded', healthStatus: 'passed', verified: true`；健康失败 → `status: 'failed', deployStatus: 'failed', healthStatus: 'failed', verified: false`（若自动恢复则记 `recovery`，原记录仍为 `failed`）；超时/取消/断连 → `status: 'manual_takeover', deployStatus: 'manual_takeover', verified: false`。
  - `ops_llm_stop`：停止并确认端口释放 → `status: 'succeeded', deployStatus: 'stopped', verified: true`。
  - `ops_llm_uninstall`：移除容器（及可选隔离缓存子目录）并验证 → `status: 'succeeded', deployStatus: 'uninstalled', verified: true`。
  - `ops_llm_register_provider`：写入并核验 059 配置 → `status: 'succeeded', deployStatus: 'succeeded', verified: true`。

### 4.5 059 多模型接入与托管隧道生命周期

- **前置校验**：仅允许对同目标、同修订、`deployStatus === 'succeeded' && healthStatus === 'passed'` 的部署调用 `ops_llm_register_provider`；默认 `highRisk: true`；当 `activate === true` 时额外强校验 `options.moduleAdmin?.() === true`。
- **端点模式（一期唯一受控通道）**：
  - 一期仅开放 `endpointMode = 'tunnel'`（对应两框架统一强制 `bindHost = '127.0.0.1'`，全面禁止 `0.0.0.0` 与 `'direct'` 明文直连，不引入安全例外）。
  - 调用 `tunnel.service.ts` 扩展方法 `openManagedTunnel({ connectionId, expectedRevision: revision, remoteHost: '127.0.0.1', remotePort: record.port, localPort })`，仅监听本机回环并构造 `http://127.0.0.1:${localPort}/v1`，将 `managedTunnelId` 写入部署记录；`ops_llm_stop` / `ops_llm_uninstall` 与应用退出时同步关闭隧道；审批详情与回执摘要均显式声明托管隧道随应用重启断开需重连。
- **安全写入 059**：
  - 调用 `aiModelSettingsService.saveManagedProvider(...)`：拒绝预设/保留 ID，禁止覆盖非本部署关联的既有提供商；命中当前 `active` 提供商时改走 `aiEngine.deferModelReload()` 而非同步 `stopIfRunning()`；密钥由主进程从 `llm:deploy:<deployId>` 读取（vLLM）或写固定占位值 `ollama-local`（Ollama，审批与摘要显式提示服务端无鉴权）。

## 5. 分阶段实施顺序

1. **阶段一（当前复审版）**：完成 `specs/117-ssh-llm-deploy/{spec.md, plan.md, tasks.md}` 修订并提交，交「灯塔」复审通过。
2. **阶段二（复审通过后）**：按「共享契约 → 纯模型校验 → 仓储 → Python 模板与连接器 → 服务层与 059/隧道内部扩展 → MCP 工具与注册/治理/审计/116/意图联动 → 单测/契约测试/离线模板测试/隔离冒烟」顺序编码验证。
3. **阶段三（具备真机/GPU 环境后）**：执行真机 CPU（Ollama）与 NVIDIA GPU（vLLM）联调，并交「船检」输出 `test-report.md`。

## 6. 测试与验证策略

1. **单元测试**：`llm-deploy.model.test.ts`、`llm-deploy.service.test.ts`，覆盖全部参数校验、GPU/多卡阻断、单次消费、并发版本冲突、TOCTOU 漂移、回滚与策略联动、孤儿密钥清理、059 `deferModelReload()`、托管隧道生命周期、未知转人工与密钥零泄露。
2. **MCP 契约、治理与 116 终态测试**：更新 `registry.test.ts`（`115 → 125`，`llmDeploy: 10`）、`deployment-governance.test.ts`（写工具 `35 → 40`）、`tool-contract.test.ts`（前 115 项哈希零变化），新增 `llm-deploy-tool.test.ts` 验证 5 写工具 `acp-outcome` 强校验、`context.ts` `_plan`/`failedProbe`/入参清空、只读/草稿拒绝与 `rollback` 禁用联动。
3. **离线 Python 模板校验**：`llm-deploy.py.test.ts` 使用假 `docker` / `nvidia-smi` / `ss` / 本地 HTTP Mock 跑通全动作、`:ro` 只读 Token 挂载、容器加固参数、`purgeWeights` 防误删离线目录、以及模拟 `> 256 KiB` 拉取输出不触发截断。
4. **隔离冒烟与构建**：在隔离 `userData` 目录执行 `npm run typecheck`、非集成全量单测与桌面构建。
5. **真机/GPU 联调（待联调）**：独立记录于 `tasks.md`，不混入本地自动化验收。

## 7. 风险分析与回退方案

| 风险 | 影响 | 缓解措施 |
|---|---|---|
| 大模型权重下载耗时超 720s 同步窗口 | 触发超时，远端容器状态不明 | 引导优先走 `offline` 离线目录或预拉镜像；超时严格收敛 `manual_takeover` 并通过 `ops_llm_status`/`ops_llm_logs` 核查，绝不自动重放 |
| 子进程拉取进度流超 256 KiB 触发 SSH 截断 | 误判回执不完整 | Python 模板内彻底抑制子进程 `stdout` 并截断 `stderr`，仅输出单行 `≤ 32 KiB` 结构化 JSON，并加专项单测验证 |
| 059 接入覆盖现有配置或杀掉运行中 Agent | 中断当前对话或损坏既有模型 | 拒绝覆盖非受管提供商；命中 `active` 时改走 `deferModelReload()` 禁用同步 `stopIfRunning()`；`activate=true` 需 `moduleAdmin` + 高危确认 |
| 托管隧道随桌面重启断开 | 已接入的 059 模型重启后连接失败 | 审批与摘要显式提示重启后需重连；`stop`/`uninstall` 同步回收隧道避免端口泄漏 |
| 卸载误删离线权重或业务容器 | 数据丢失或业务中断 | 强校验 5 项 `opswharf.managed=llm-deploy` 标签；`purgeWeights` 严禁触碰 `offlineModelDir`，仅清理无其他容器引用的本服务隔离缓存子目录 |

**回退方案**：
- 运行时紧急处置：在 AI 治理弹窗禁用 5 个 `ops_llm_*` 写工具即可零停机阻断变更；远端受管容器可按 `opswharf.managed=llm-deploy` 标签在 SSH 工作区人工核对处理。
- 代码级回退：撤回 `llmDeploy` 工厂注册、5 个 `WRITE_TOOLS` 条目与新增文件即可完全恢复至 `develop` 基线，不影响既有 115 个工具与既有部署/模型配置。
