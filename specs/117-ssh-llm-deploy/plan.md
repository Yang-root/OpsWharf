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
  ai/mcp/registry.ts (+10 ops_llm_* 工具，追加于末尾)
  ai/mcp/tools/llm-deploy.tools.ts (新建)
  ai/mcp/tools/context.ts (审计入参清空 + receiptWrites 登记)
  ai/agent-task/acp-outcome.ts (deploymentActions 登记)
  ai/agent-task/acp-cycle.ts (只读复验 repeatable 登记)
  ai/cross-module.ts (意图识别与部署纪律提示)
        │
        ▼
[Service 层]
  services/llm-deploy.service.ts (新建：预检/计划/审批执行/复验/日志/停启/回滚/卸载/059 接入)
  services/llm-deploy.model.ts (新建：纯函数参数校验、矩阵评估、哈希与计划文本生成)
  复用：deploy-probe.service.ts、deployment-lock.ts、ssh.service.ts、
       ai-model-settings.service.ts、tunnel.service.ts、ssh-evidence.ts
        │
        ▼
[Model 层]
  models/llm-deploy.repository.ts (新建：原子持久化、版本归档、启动中断恢复)
  复用：secret.store.ts (safeStorage 加密存储 vLLM 端点密钥与 059 提供商密钥)
        │
        ▼
[Connector 层]
  connectors/llm-deploy.py (新建：固定 Linux Python 模板，stdin JSON，无 shell)
  connectors/llm-deploy.connector.ts (新建：调用 sshDeploymentExecutor 封装与回执解析)
  复用：deployment-executor.ts (posixQuote / 超时 / 取消)、ssh.connector.ts
```

## 2. 强制复用模块与既有代码联动清单

阶段二编码时，以下既有文件需按精确范围联动更新（不破坏既有行为与契约）：

| 复用机制 | 既有文件路径 | 联动方式与约束 |
|---|---|---|
| 106 环境探测与目标修订 | `apps/desktop/src/main/services/deploy-probe.service.ts`<br>`apps/desktop/src/main/services/deploy.service.ts` | 复用 `assessDeployHost` OS/架构矩阵思想与 `deployTargetRevision(connection)` 连接指纹；不改 `ops_env_probe` 现有返回结构 |
| 109 执行器与证据脱敏 | `apps/desktop/src/main/connectors/deployment-executor.ts`<br>`apps/desktop/src/main/services/ssh-evidence.ts`<br>`apps/desktop/src/main/ai/mask.ts` | 复用 `sshDeploymentExecutor(client).run('/usr/bin/python3', ['-I', '-c', program], ...)` 的 `posixQuote`/取消/超时；在 `mask.ts` 与 `ssh-evidence.ts` 追加 `hf_` / `ms-` / `HF_TOKEN` / `MODELSCOPE_API_TOKEN` 脱敏模式 |
| 109/114 主机锁与限流 | `apps/desktop/src/main/services/deployment-lock.ts`<br>`apps/desktop/src/main/services/operation-limits.ts` | 全部写操作共用 `withDeploymentLock(connectionId, ...)`（4 并发目标 / 120 次每分钟）；`registry.ts` 自动经 `AgentToolGate` 实施写互斥与 90 次/分钟限流 |
| 114 写工具治理清单 | `apps/desktop/src/shared/contracts/write-tools.ts`<br>`apps/desktop/src/main/ai/governance.model.ts` | 在 `WRITE_TOOLS` 追加 5 个写工具（`ops_llm_apply`、`ops_llm_stop`、`ops_llm_rollback`、`ops_llm_uninstall`、`ops_llm_register_provider`）；治理 UI 与主进程自动共享 |
| MCP 注册表 | `apps/desktop/src/main/ai/mcp/registry.ts` | 追加 `{ domain: 'llmDeploy', create: createLlmDeployTools }` 至 `DOMAIN_FACTORIES`，在 `EXPECTED_TOOL_ORDER` 末尾追加 10 个 `ops_llm_*` 工具 |
| 审计与回执脱敏 | `apps/desktop/src/main/ai/mcp/tools/context.ts` | 5 个写工具加入 `receiptWrites`；`guarded()` 中对 `name.startsWith('ops_llm_')` 清空原始入参 `args='{}'`，仅记录 `{ planId, planHash }` / `{ evidenceRef }` |
| 116 审批绑定与终态核验 | `apps/desktop/src/main/ai/engine.ts`<br>`apps/desktop/src/main/ai/agent-task/acp-outcome.ts`<br>`apps/desktop/src/main/ai/agent-task/acp-cycle.ts` | 写工具统一走 `options.requestApproval({ connectionId, kind: 'execute', deploymentApprovalId, deploymentEnv, highRisk, title, detail })`；5 个写工具加入 `deploymentActions`，4 个只读工具加入 `repeatable` |
| 意图路由与任务约定 | `apps/desktop/src/main/ai/cross-module.ts` | 在 `RELEASE_PATTERN` 与 `EXPLICIT_ACTION_PATTERNS` 补充 Ollama / vLLM / 大模型部署关键词，并在 `release` 提示段补充 `ops_llm_*` 预检→计划→审批→验证→接入纪律 |
| 059 多模型接入 | `apps/desktop/src/main/services/ai-model-settings.service.ts`<br>`apps/desktop/src/main/models/ai-model-settings.store.ts` | `ops_llm_register_provider` 复用 `aiModelSettingsService.saveProvider(...)` 与 `aiModelSettingsService.activate(..., guard)`（后者自动调用 `aiEngine.deferModelReload()`，不中断当前对话）；不改动 059 原有接口签名 |
| 共享类型与启动恢复 | `apps/desktop/src/shared/api.ts`<br>`apps/desktop/src/main/index.ts` | `shared/api.ts` 导出 `contracts/llm-deploy`；应用启动单例初始化时调用 `recoverInterruptedLlmDeployments()` 收敛中断记录 |

## 3. 新增文件清单（阶段二交付范围）

| 文件路径 | 层级 | 职责 |
|---|---|---|
| `apps/desktop/src/shared/contracts/llm-deploy.ts` | Shared | `ops_llm_*` 共享类型定义（预检报告、计划、部署记录、回执、验证与日志摘要） |
| `apps/desktop/src/main/connectors/llm-deploy.py` | Connector | 固定 Linux Python 模板：只读预检、镜像/模型拉取、受管容器启停/回滚/卸载、`/v1/models` + 测试推理健康检查、日志采集 |
| `apps/desktop/src/main/connectors/llm-deploy.connector.ts` | Connector | 封装 `sshDeploymentExecutor` 调用 `llm-deploy.py`、超时与字节上限保护、严格 JSON 回执校验与错误归一 |
| `apps/desktop/src/main/models/llm-deploy.repository.ts` | Model | `userData/llm-deployments.json` 原子串行持久化、版本归档 `v<N>.json`（`0600`）、启动中断恢复 |
| `apps/desktop/src/main/services/llm-deploy.model.ts` | Service (Pure) | 严格参数白名单校验、支持矩阵/GPU 阻断评估、离线目录与镜像引用正则校验、计划哈希与审批详情渲染 |
| `apps/desktop/src/main/services/llm-deploy.service.ts` | Service | 短期计划池（TTL 5 分钟、上限 32、单次消费）、主机锁、审批后二次核验、自动/手动回滚、059 一键接入编排 |
| `apps/desktop/src/main/ai/mcp/tools/llm-deploy.tools.ts` | MCP Tool | 注册 10 个 `ops_llm_*` 工具，复用 `guarded` / `guardedWrite` / `sshGuard` 范围与策略守卫 |
| `apps/desktop/src/main/services/llm-deploy.model.test.ts` | Test | 参数校验、GPU 阻断、矩阵评估、哈希与脱敏单元测试 |
| `apps/desktop/src/main/services/llm-deploy.service.test.ts` | Test | 计划单次消费、修订漂移、并发锁、回滚、未知转人工、059 接入与密钥零泄露测试 |
| `apps/desktop/src/main/ai/mcp/llm-deploy-tool.test.ts` | Test | MCP 工具契约、只读/草稿阻断、114 策略禁用、审批前后策略加严、审计脱敏测试 |
| `apps/desktop/src/main/connectors/llm-deploy.py.test.ts` | Test | 离线模板校验测试：使用本地临时目录、假 `docker`/`nvidia-smi` 脚本与本地 HTTP Mock 服务验证 `llm-deploy.py` 全动作 |

## 4. 关键技术设计细节

### 4.1 固定 Python 模板 `llm-deploy.py` 协议与安全边界

- **输入协议**：仅从 `sys.stdin` 读取单份 JSON `{ action, spec, expected?, runtimeSecret? }`；绝不通过命令行参数传递模型参数、路径或密钥。
- **动作枚举**：严格限定为 `probe`、`pull_and_start`、`verify`、`logs`、`stop`、`uninstall` 六个固定分支，拒绝未知 `action`。
- **路径与文件防护**：
  - `modelCacheDir` / `offlineModelDir` 必须为绝对路径、禁止 `..` 与控制字符、通过 `os.path.realpath` + `lstat` 拒绝符号链接穿越与全局可写（`mode & 0o002`）目录。
  - `hostTokenFile`（可选）仅允许位于登录用户 `$HOME` 内、属主为当前 UID、权限严格为 `0600` 的普通文件（`O_NOFOLLOW`），读取后仅写入临时 `--env-file`（`0600`），绝不打印、绝不写入返回 JSON。
- **容器归属校验**：启动容器时注入固定标签 `opswharf.managed=llm-deploy`、`opswharf.llm.service=<serviceName>`、`opswharf.llm.deploy_id=<deployId>`、`opswharf.llm.framework=<framework>`、`opswharf.llm.version=<version>`。执行 `stop` / `logs` / `uninstall` 前，先以 `docker inspect` 核对目标容器标签与请求完全匹配，否则拒绝操作。
- **固定白名单网络探测**：`probe` 仅对内置枚举主机执行只读 HTTPS HEAD / TCP 探测（`registry-1.docker.io`、`huggingface.co`、`hf-mirror.com`、`modelscope.cn`、`registry.ollama.ai`），超时 5 秒，绝不接受任意自定义 URL（防 SSRF）。

### 4.2 凭据零落盘与防泄露设计

1. **vLLM 端点 API Key**：
   - `ops_llm_apply` 执行前，主进程生成随机 32 字节 Base64URL 密钥，立即经 `safeStorage` 加密写入 `secret.store`（键 `llm:deploy:<deployId>`）。
   - 仅在调用 `llm-deploy.py` 时经 stdin 传入内存对象；Python 模板写入 `0600` 临时 env 文件挂载/传递给容器后在 `finally` 块立即 `unlink`。
   - 严禁把该密钥写入 `llm-deployments.json`、版本归档 `v<N>.json`、审批详情、审计 JSONL、任务进度卡或工具返回体。
2. **私有模型仓库 Token（HF / ModelScope）**：
   - 拉取模型阶段优先使用短生命周期 `--rm` 临时容器（挂载同一 `modelCacheDir`）完成权重下载；下载完成后临时容器立即销毁，长驻推理容器以离线模式加载缓存权重，不持有仓库 Token。
3. **日志与推理回显隔离**：
   - `verify` 返回的测试推理文本上限 128 字符，经 `sshEvidence()` 清理控制字符、脱敏潜在密钥与提示注入特征，并打标 `untrusted: true`。
   - `logs` 仅在 Python 侧统计行数与错误/OOM 命中，截取脱敏尾部上限 2 KiB 后再经主进程 `sshEvidence()` 二次过滤。

### 4.3 计划哈希、单次审批与并发控制

- **短期计划池**：内存 `Map<planId, StoredLlmPlan>`，TTL 5 分钟、最大容量 32、定时器 `.unref()` 防阻塞退出。
- **计划哈希**：`sha256(JSON.stringify({ planWithoutHash, targetRevision, normalizedSpec }))`，覆盖目标连接、修订、框架、镜像、模型、来源、端口、绑定地址、参数与可选 `rollbackVersion`。
- **单次消费顺序**：`ops_llm_apply` 校验 `planId`/`planHash`/`connectionId`/`revision` 后**立即 `plans.delete(planId)`**，再触发 `options.requestApproval(...)`；审批通过后复查策略/范围/修订/取消信号，再调用 `withDeploymentLock(connectionId, ...)` 并在锁内再次核验目标修订与端口占用。
- **独立写工具绑定**：`ops_llm_stop`、`ops_llm_rollback`、`ops_llm_uninstall`、`ops_llm_register_provider` 均在主进程构造即时只读快照与 `planHash`，通过同一 `requestApproval` 通道（含 `deploymentApprovalId`、`deploymentEnv`、高风险标 `highRisk: true`）审批并受主机锁与 114 策略双重保护。

### 4.4 健康检查与失败收敛

- **两段式健康检查（必选）**：
  1. 在 `startupTimeoutSec` 内每 3 秒轮询目标机 `http://127.0.0.1:<port>/v1/models`（携带 vLLM Bearer Key），确认 HTTP 200 且响应 `data[].id` 包含预期模型名。
  2. 执行 1 次 `POST http://127.0.0.1:<port>/v1/chat/completions`（`max_tokens: 8`、`temperature: 0`、`stream: false`），确认 HTTP 200 且 `choices[0].message.content` 为非空字符串，记录 `latencyMs`。
- **结果判定矩阵**：
  - 两段均通过 → `status = 'succeeded'`，`healthStatus = 'passed'`。
  - 容器启动明确退出或健康窗口内确定失败（非取消、非断连）→ `status = 'failed'`，`healthStatus = 'failed'`；仅当计划中明确授权 `rollbackVersion` 且未取消时，在**同一主机锁**内恢复已核验历史版本并复验，恢复结果写入 `recovery`，原部署保持 `failed`。
  - SSH 断连、超时、任务取消或回执不完整 → `status = 'manual_takeover'`，输出最后阶段与人工排查步骤，严禁自动重放写入。

### 4.5 059 多模型一键接入编排

- **前置校验**：仅允许对同目标、同修订、且 `status === 'succeeded' && healthStatus === 'passed'` 的部署调用 `ops_llm_register_provider`（可选在审批前复查一次实时状态）。
- **端点 URL 构造**：
  - `endpointMode = 'direct'`：仅允许部署时 `bindHost === '0.0.0.0'`，自动拼装 `http://${connection.host}:${record.port}/v1`（拒绝接受任意外部 URL）。
  - `endpointMode = 'tunnel'`：通过 `tunnel.service.ts` 建立本地回环转发 `127.0.0.1:<localPort> → 127.0.0.1:<record.port>`，拼装 `http://127.0.0.1:${localPort}/v1`（在返回摘要中注明应用重启后需重连隧道）。
- **密钥与配置写入**：
  - 主进程从 `secret.store` 读取 `llm:deploy:<deployId>`（vLLM）或使用本地占位值（Ollama，视 Q1 评审结论调整），调用 `aiModelSettingsService.saveProvider({ providerId, label, api: 'openai-completions', baseURL, models: [{ id: servedModelName, input, contextWindow, maxTokens }], apiKey })`。
  - 默认 `activate = false`（只登记不切走当前会话模型）；当用户明确要求 `activate = true` 时，经审批后调用 `aiModelSettingsService.activate({ providerId, modelId }, guard)`，借助既有 `aiEngine.deferModelReload()` 在本轮对话结束后重启引擎生效，不中断当前回复。

## 5. 分阶段实施顺序

1. **阶段一（当前）**：完成 `specs/117-ssh-llm-deploy/{spec.md, plan.md, tasks.md}` 并提交，交「灯塔」评审确认范围与 Q1–Q5 决策点。
2. **阶段二（评审通过后）**：按「共享契约 → 纯模型校验 → 仓储 → Python 模板与连接器 → 服务层 → MCP 工具与注册/治理/审计/意图联动 → 单测/契约测试/离线模板测试/隔离冒烟」顺序编码验证。
3. **阶段三（具备真机/GPU 环境后）**：执行真机 CPU（Ollama）与 NVIDIA GPU（vLLM）联调，并交「船检」输出 `test-report.md`。

## 6. 测试与验证策略

1. **单元测试**：`llm-deploy.model.test.ts`、`llm-deploy.service.test.ts`，模拟 SSH 连接器、`safeStorage`、`aiModelSettingsService`、部署锁与时钟，覆盖正/负向与边界条件。
2. **MCP 契约与治理测试**：更新并运行 `registry.test.ts`、`tool-contract.test.ts`、`deployment-governance.test.ts`，新增 `llm-deploy-tool.test.ts` 验证 10 工具顺序、5 写工具治理开关、只读/草稿拒绝、审批前后策略加严、单次消费与审计零泄露。
3. **离线 Python 模板校验**：`llm-deploy.py.test.ts` 通过真实本机 Python 3（或隔离环境）+ 临时目录 + 假 `docker` / `nvidia-smi` / `ss` / 本地 HTTP `/v1/models` & `/v1/chat/completions` Mock 跑通 `probe`、`pull_and_start`、`verify`、`logs`、`stop`、`uninstall` 及失败回退，无需真实 GPU。
4. **隔离冒烟与构建**：在隔离 `userData` 目录执行 `npm run typecheck`、非集成全量单测与桌面构建。
5. **真机/GPU 联调（待联调）**：清晰单列于 `tasks.md`，不混入本地自动化验收。

## 7. 风险分析与回退方案

| 风险 | 影响 | 缓解措施 |
|---|---|---|
| 大模型权重下载耗时超 15 分钟任务预算 | 触发取消/超时，远端容器状态不明 | 默认优先建议镜像源/离线目录；超长拉取超时后严格收敛为 `manual_takeover` 并引导用 `ops_llm_status` / `ops_llm_logs` 核对现场，不重放 |
| 容器绑定 `0.0.0.0` 暴露未鉴权推理端口 | 内网未授权调用或滥用 GPU | 默认绑定 `127.0.0.1`；选 `0.0.0.0` 时在审批弹窗标高风险并强制二次确认；vLLM 默认注入随机 `--api-key` |
| 宿主机显存碎片或 OOM 导致推理服务反复重启 | 容器 Running 但 `/v1/chat/completions` 失败 | 健康检查强制执行 `/v1/models` + 实际推理验证；日志摘要识别 OOM 关键字 |
| 卸载误删业务容器或用户模型目录 | 数据或业务中断 | 严格校验 `opswharf.managed=llm-deploy` 多重标签；`purgeWeights` 默认 `false` 且开启时需高风险二次确认 |
| 059 接入配置损坏或切换后引擎异常 | 影响现有 DeepSeek 对话 | 默认不自动切换 `active`；`activate=true` 走 `deferModelReload()`；059 原有损坏备份与回退机制保持不变 |

**回退方案**：
- 运行时紧急处置：直接在 AI 治理弹窗禁用 5 个 `ops_llm_*` 写工具即可零停机阻断全部变更；已部署的远端容器可由运维按 `opswharf.managed=llm-deploy` 标签在 SSH 工作区人工核对并 `docker stop/rm`。
- 代码级回退：撤回 `llmDeploy` 工厂注册、5 个 `WRITE_TOOLS` 条目与新增文件即可完全恢复至 `develop` 基线，不影响既有 115 个工具与既有部署/模型配置归档。
