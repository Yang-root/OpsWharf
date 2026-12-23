# 117 任务跟踪（117-ssh-llm-deploy）

> 说明：当前仅执行**阶段一（规格三件套复审版）**；阶段二任务待「灯塔」复审通过后启动；无真实 GPU 测试机，真机验证项明确标为「待联调」；`test-report.md` 留给「船检」，本阶段不创建。

## 阶段一：规格三件套

| 编号 | 任务内容与完成标准 | 产出路径 | 状态 |
|---|---|---|---|
| T117-0 | 核对 `develop@935a7bd` 基线与 059/106/109/114/116 源码，完成规格三件套初稿并按「灯塔」首轮评审意见完成全部 7 项必改项、5 项建议项及 Q1–Q5 决策收敛 | `specs/117-ssh-llm-deploy/{spec.md,plan.md,tasks.md}` | 已完成（待灯塔复审） |

## 阶段二：核心实现与本地自动化验证（待复审通过后启动）

| 编号 | 任务内容与完成标准 | 涉及路径 | 验证方式 | 状态 |
|---|---|---|---|---|
| T117-1 | 定义共享契约类型（严格区分动作回执 `LlmActionStatus` 与资源态 `LlmDeployStatus`）并同步 114 `WRITE_TOOLS`（5 写工具，35 → 40）；`shared/api.ts` 导出新类型，不改动既有契约签名 | `shared/contracts/llm-deploy.ts`<br>`shared/contracts/write-tools.ts`<br>`shared/api.ts` | `npm run typecheck` | 待阶段二 |
| T117-2 | 实现纯模型校验与支持矩阵评估：默认固定镜像常量与自定义镜像规则（禁 `:latest`）、移除 `Compose v2+` 硬阻断、vLLM 无 GPU 与多卡 `tensorParallelSize > GPU 数` 硬阻断、Ollama 与 vLLM 均禁 `0.0.0.0` 及 `direct` 明文直连（一期仅开放 `127.0.0.1` + 托管 `tunnel`）、Ollama 禁 `servedModelName`、`startupTimeoutSec ∈ [60, 720]`、完整 `deployTargetRevision` 哈希与审批文案 | `main/services/llm-deploy.model.ts`<br>`main/services/llm-deploy.model.test.ts` | 单元测试（正/负向与边界全覆盖） | 待阶段二 |
| T117-3 | 实现持久化仓储：原子串行读写 `llm-deployments.json`、版本归档 `v<N>.json`（`0600`，无明文密钥）、版本保留与启动中断恢复 `recoverInterruptedLlmDeployments()` 并接入 `main/index.ts` | `main/models/llm-deploy.repository.ts`<br>`main/index.ts` | 仓储单测（并发预留、损坏兜底、重启恢复） | 待阶段二 |
| T117-4 | 编写固定 Python 模板 `llm-deploy.py` 与 `llm-deploy.connector.ts`：stdin JSON、无 shell、OS/Docker/GPU&卡数/Toolkit/磁盘/端口/白名单网络预检、服务级隔离缓存 `services/<serviceName>/`、Ollama `/root/.ollama` 卷与最小受控 Modelfile、`:ro` 只读直挂 `$HOME` `0600` Token 文件至 `--rm` 拉取容器（禁 `--env-file`/`-e`）、vLLM 禁 `--api-key` CLI、容器安全加固（禁 `--privileged`/`--network=host`/`docker.sock`，加 `no-new-privileges` 与 `--shm-size`）、同服务 `-prev` 切换协议、抑制子进程大输出防 256 KiB 截断（单行 JSON `≤ 32 KiB`）、`/v1/models` + 测试推理健康检查、日志脱敏 | `main/connectors/llm-deploy.py`<br>`main/connectors/llm-deploy.connector.ts`<br>`main/connectors/llm-deploy.py.test.ts` | 离线模板校验测试（含 Mock `docker`/`nvidia-smi`/HTTP 服务、`:ro` Token 挂载、容器加固参数、`purgeWeights` 防误删离线目录、以及模拟 `> 256 KiB` 子进程拉取输出防截断测试） | 待阶段二 |
| T117-5 | 实现主进程部署服务与最小内部扩展：短期计划池（TTL 5m、单次消费）、锁内强校验完整修订与 `nextVersion === plan.version`、4 直接写工具锁内二次核验防 TOCTOU、`ops_llm_rollback` 完整前置校验、`sk-ow-` 随机密钥与确认失败孤儿密钥清理、`purgeWeights` 隔离校验、超时/取消/断连收敛 `manual_takeover`；扩展 `aiModelSettingsService.saveManagedProvider`（命中活跃改走 `deferModelReload()` 禁同步 `stopIfRunning()`、禁覆盖非受管提供商）与 `tunnel.service.ts` 主进程托管隧道（不耦合窗口 ID、校验修订、`stop`/`uninstall` 同步回收） | `main/services/llm-deploy.service.ts`<br>`main/services/ai-model-settings.service.ts`<br>`main/services/tunnel.service.ts`<br>`main/services/llm-deploy.service.test.ts` | 服务层单测（锁互斥、单次消费、并发版本冲突、TOCTOU 漂移、回滚、孤儿密钥清理、更新活跃 059 提供商不杀引擎、`activate` 校验 `moduleAdmin`、托管隧道回收、`purgeWeights` 绝不删 `offlineModelDir`、未知转人工、密钥零泄露） | 待阶段二 |
| T117-6 | 注册 10 个 `ops_llm_*` MCP 工具并完成全链路联动：`llm-deploy.tools.ts`（显式 `signal && !signal.aborted`、`ops_llm_stop/rollback/uninstall/register_provider` 标 `highRisk: true`、`ops_llm_apply` 含 `rollbackVersion` 时联动复核 `ops_llm_rollback` 禁用策略）、`registry.ts` 末尾追加、`context.ts`（5 写工具入 `receiptWrites`、`ops_llm_*` 清空入参、`ops_llm_plan` 入 `_plan`、`ops_llm_verify` 入 `failedProbe`）、`acp-outcome.ts`（5 写工具入 `deploymentActions`、`apply`/`rollback` 强校验 `healthStatus/recovery`、`verify` 校验 `ok`）、`acp-cycle.ts`（`repeatable` 精确追加 `ops_llm_probe/status/verify`）、`cross-module.ts`（补 `卸载`/只读锁/planOnly/顺序修正）、`mask.ts` 与 `ssh-evidence.ts`（补 `hf_`/`ms-`/`sk-ow-` 正则） | `main/ai/mcp/tools/llm-deploy.tools.ts`<br>`main/ai/mcp/registry.ts`<br>`main/ai/mcp/tools/context.ts`<br>`main/ai/agent-task/acp-outcome.ts`<br>`main/ai/agent-task/acp-cycle.ts`<br>`main/ai/cross-module.ts`<br>`main/ai/mask.ts`<br>`main/services/ssh-evidence.ts` | `llm-deploy-tool.test.ts`（含 5 写工具 `acp-outcome` 终态验收、`ops_llm_rollback` 禁用联动、审计脱敏）+ 更新：`registry.test.ts`（总工具 `115 → 125`，`llmDeploy: 10`）、`deployment-governance.test.ts`（写工具 `35 → 40`）、`tool-contract.test.ts`（断言前 115 项哈希零变化） | 待阶段二 |
| T117-7 | 本地全量门禁与隔离冒烟：运行 `npm run typecheck`、非集成全量单测、离线模板校验、隔离 `userData` 构建与 AI 治理写工具开关/审计导出走查，确认既有 115 工具与 059/106/109/114/116 无回归 | 全仓非集成测试与隔离构建 | `typecheck` + vitest + 隔离构建 | 待阶段二 |

## 阶段三：真机与 GPU 联调（待联调）

> 因当前无真实 NVIDIA GPU 测试机，以下联调项明确留作「待联调」，不得以 Mock 测试替代；完成后由「船检」在 `specs/117-ssh-llm-deploy/test-report.md` 归档验收证据。

- [ ] **T117-R1 [待联调]** 真实 Linux CPU 主机：Ollama Docker 预检 → 计划 → 审批部署 → 模型拉取（Ollama / HF / ModelScope / 离线 GGUF）→ `/v1/models` + 测试推理验收 → 托管隧道一键接入 059 并发起真实问答。
- [ ] **T117-R2 [待联调]** 真实 NVIDIA GPU Linux 主机（含驱动 + `nvidia-container-toolkit`）：vLLM Docker 预检（含无 GPU / 显存不足 / 多卡超限负向对照）→ 计划 → 审批部署 → `/v1/models` + 测试推理验收 → 停止 / 回滚 / 卸载全链路验证 → 接入 059。
- [ ] **T117-R3 [待联调]** 真实故障注入演练：部署中 SSH 断连、用户中途取消、显存 OOM 失败后核实容器现场与 `manual_takeover` 状态、禁止自动重放。
- [ ] **T117-R4 [待联调]** 真实桌面端多轮交互走查：验证 Agent 对话编排、任务进度卡步骤更新、生产/高危二次确认弹窗、AI 治理禁用写工具及审计 JSONL 导出无任何密钥残留。
