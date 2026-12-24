# 117 任务跟踪（117-ssh-llm-deploy）

> 说明：阶段一规格三件套已获「灯塔」复审通过；阶段二核心实现与本地自动化门禁已全部完成并实跑通过，待「灯塔」代码评审与「船检」验收；无真实 GPU 测试机，真机验证项明确标为「待联调」；`test-report.md` 留给「船检」，本阶段不创建。

## 阶段一：规格三件套

| 编号 | 任务内容与完成标准 | 产出路径 | 状态 |
|---|---|---|---|
| T117-0 | 核对 `develop@935a7bd` 基线与 059/106/109/114/116 源码，完成规格三件套初稿并按「灯塔」首轮评审意见及 Q4 更正口径完成全部 7 项必改项、5 项建议项及 Q1–Q5 决策收敛 | `specs/117-ssh-llm-deploy/{spec.md,plan.md,tasks.md}` | 已完成（灯塔复审通过，`5c03492`） |

## 阶段二：核心实现与本地自动化验证

| 编号 | 任务内容与完成标准 | 涉及路径 | 验证方式 | 状态 |
|---|---|---|---|---|
| T117-1 | 定义共享契约类型（严格区分动作回执 `LlmActionStatus` 与资源态 `LlmDeployStatus`）并同步 114 `WRITE_TOOLS`（5 写工具，35 → 40）；`shared/api.ts` 导出新类型，不改动既有契约签名 | `shared/contracts/llm-deploy.ts`<br>`shared/contracts/write-tools.ts`<br>`shared/api.ts` | `npm run typecheck` 通过 | 已完成 |
| T117-2 | 实现纯模型校验与支持矩阵评估：默认固定镜像常量（`ollama/ollama:0.5.7`、`vllm/vllm-openai:v0.7.3`）与自定义镜像规则（禁 `:latest`）、移除 `Compose v2+` 硬阻断、vLLM 无 GPU 与多卡 `tensorParallelSize > GPU 数` 硬阻断、Ollama 与 vLLM 均禁 `0.0.0.0` 及 `direct` 明文直连（一期仅开放 `127.0.0.1` + 托管 `tunnel`）、Ollama 禁 `servedModelName` 与私有 `hostTokenFile`（提示改用 `offline` 离线目录）、`startupTimeoutSec ∈ [60, 720]`、`modelCacheRoot` 严格收紧在 `$HOME` 内、`probe` 前置校验 `hostTokenFile`、完整 `deployTargetRevision` 哈希与审批文案 | `main/services/llm-deploy.model.ts`<br>`main/services/llm-deploy.model.test.ts` | `llm-deploy.model.test.ts`（5/5 通过） | 已完成 |
| T117-3 | 实现持久化仓储：原子串行读写 `llm-deployments.json`、版本归档 `v<N>.json`（`0600`，无明文密钥）、版本保留与启动中断恢复 `recoverInterruptedLlmDeployments()` 并接入 `main/index.ts` | `main/models/llm-deploy.repository.ts`<br>`main/index.ts` | 仓储与启动恢复单测通过（见 `llm-deploy.service.test.ts`） | 已完成 |
| T117-4 | 编写固定 Python 模板 `llm-deploy.py` 与严格单向分层 `llm-deploy.connector.ts`（仅接收 `SshTarget`，不依赖 Service；仅对 `error` 脱敏不误伤合法路径与状态码）：stdin JSON、无 shell、OS/Docker/GPU&卡数/Toolkit/磁盘/端口（无 `ss` 严格返回 `unknown`）/白名单网络/`hostTokenFile`（逐级父目录软链校验）预检、服务级隔离缓存（强校验 `$HOME` 内）、vLLM `--entrypoint python3` 拉取至 `/root/.cache/model` 并离线启动（移除多余 `VLLM_USE_MODELSCOPE=true`）、Ollama `/root/.ollama` 卷与 `/api/version` 就绪等待、原生 `ollama pull modelscope.cn/<model>` / `hf.co/<model>`（不重复拼接前缀）及离线 GGUF 最小受控 Modelfile、`:ro` 只读直挂 `$HOME` `0600` Token、`-e VLLM_API_KEY` + 子进程 `env` 透传、容器安全加固、非运行态受管 `-prev` 清理与卸载同步清理、后台线程消费 stderr 且 `finally` 显式关闭 `proc.stderr` 的真超时 `run_quiet`（抑制大输出防 256 KiB 截断，单行 JSON `≤ 32 KiB`）、`/v1/models` + 测试推理健康检查、日志脱敏 | `main/connectors/llm-deploy.py`<br>`main/connectors/llm-deploy.connector.ts`<br>`main/connectors/llm-deploy.py.test.ts` | `llm-deploy.py.test.ts`（Python 3.13.15 实跑 4/4 通过：覆盖 vLLM `--entrypoint`/`/root/.cache/model`/verify/stop、Ollama 原生 `modelscope.cn` 防重复前缀与共享缓存防误删、Ollama 离线 GGUF 受控 Modelfile 与 `purgeWeights` 保护 `offlineModelDir`、`probe` 含无 `ss` 返回 `unknown`/`cache_scope`/`token_symlink`/残留 `-prev` 清理） | 已完成 |
| T117-5 | 实现主进程部署服务与最小内部扩展：短期计划池（TTL 5m、单次消费）、锁内强校验完整修订与 `nextVersion === plan.version`、4 直接写工具锁内二次核验防 TOCTOU、新版本成功回收同服务旧记录隧道并置为 `stopped`、`stop`/`uninstall`/`register_provider` 强校验最新部署、`ops_llm_rollback` 完整前置校验且成功回执不附带 `recovery`、`sk-ow-` 随机密钥与确认失败孤儿密钥清理、`registerLlmProvider` 写入成功但 `activate` 失败关闭隧道并给出明确提示、`sshEvidence` 收敛至 `tailSummary`/`sampleOutputPreview`；扩展 `aiModelSettingsService.saveManagedProvider` 与 `tunnel.service.ts` 主进程托管隧道 | `main/services/llm-deploy.service.ts`<br>`main/services/ai-model-settings.service.ts`<br>`main/services/tunnel.service.ts`<br>`main/services/llm-deploy.service.test.ts` | `llm-deploy.service.test.ts`（6/6 通过，覆盖自动/手动回滚、旧记录禁误接入 059、激活失败回滚隧道提示与路径不被误伤） | 已完成 |
| T117-6 | 注册 10 个 `ops_llm_*` MCP 工具并完成全链路联动：`llm-deploy.tools.ts`（显式 `signal && !signal.aborted`、`ops_llm_stop/rollback/uninstall/register_provider` 标 `highRisk: true`、`ops_llm_apply` 含 `rollbackVersion` 时联动复核 `ops_llm_rollback` 禁用策略）、`registry.ts` 末尾追加、`context.ts`（5 写工具入 `receiptWrites`、`ops_llm_*` 清空入参、`ops_llm_plan` 入 `_plan`、`ops_llm_verify` 入 `failedProbe`）、`acp-outcome.ts`（5 写工具入 `deploymentActions`、`apply`/`rollback` 强校验 `healthStatus/recovery`、`stop`/`uninstall`/`register_provider` 显式校验 `verified === true`、`verify` 校验 `ok`）、`acp-cycle.ts`（`repeatable` 精确追加 `ops_llm_probe/status/verify`）、`cross-module.ts`（补 `卸载`/只读锁/planOnly/顺序修正）、`mask.ts` 与 `ssh-evidence.ts`（补 `hf_`/`ms-`/`sk-ow-` 正则） | `main/ai/mcp/tools/llm-deploy.tools.ts`<br>`main/ai/mcp/registry.ts`<br>`main/ai/mcp/tools/context.ts`<br>`main/ai/agent-task/acp-outcome.ts`<br>`main/ai/agent-task/acp-cycle.ts`<br>`main/ai/cross-module.ts`<br>`main/ai/mask.ts`<br>`main/services/ssh-evidence.ts` | `llm-deploy-tool.test.ts`（4/4 通过）、`registry.test.ts`（6/6 通过，115→125，`llmDeploy: 10`）、`deployment-governance.test.ts`（8/8 通过，写工具 35→40）、`tool-contract.test.ts`（1/1 通过，前 115 项哈希零变化，快照 +96/-0）、`mask.test.ts`（10/10 通过）、`cross-module.test.ts`（13/13 通过） | 已完成 |
| T117-7 | 本地全量门禁与隔离构建实跑（工作目录 `apps/desktop`，灯塔有条件通过收口复测版）：<br>1. `npm run typecheck`：`tsc --noEmit` 0 错误通过；<br>2. `npm run build`：`tsc --noEmit && electron-vite build` 通过（`out/main/index.js` 2,074.66 kB、`out/preload/index.js` 20.01 kB、`out/renderer/index.html` + 资源）；<br>3. `npm test`（`vitest run`）：**210 passed \| 11 skipped (221 files)，1,953 passed \| 66 skipped (2,019 tests)，0 failed**（86.84s；11 个 skipped 为既有实机 `*.integration.test.ts`）；<br>4. 契约快照与离线模板校验：`tool-contract.test.ts.snap` 相对 `develop@935a7bd` 仅末尾新增 10 工具（+96/-0，前 115 项哈希零变化）；`llm-deploy.py.test.ts` 4/4 全通过 | 全仓非集成测试与隔离构建 | 全量门禁实跑通过 | 已完成 |

## 阶段三：真机与 GPU 联调（待联调）

> 因当前无真实 NVIDIA GPU 测试机，以下联调项明确留作「待联调」，不得以 Mock 测试替代；完成后由「船检」在 `specs/117-ssh-llm-deploy/test-report.md` 归档验收证据。

- [ ] **T117-R1 [待联调]** 真实 Linux CPU 主机：Ollama Docker 预检 → 计划 → 审批部署 → 模型拉取（Ollama / HF / ModelScope / 离线 GGUF）→ `/v1/models` + 测试推理验收 → 托管隧道一键接入 059 并发起真实问答。
- [ ] **T117-R2 [待联调]** 真实 NVIDIA GPU Linux 主机（含驱动 + `nvidia-container-toolkit`）：vLLM Docker 预检（含无 GPU / 显存不足 / 多卡超限负向对照）→ 计划 → 审批部署 → `/v1/models` + 测试推理验收 → 停止 / 回滚 / 卸载全链路验证 → 接入 059。
- [ ] **T117-R3 [待联调]** 真实故障注入演练：部署中 SSH 断连、用户中途取消、显存 OOM 失败后核实容器现场与 `manual_takeover` 状态、禁止自动重放。
- [ ] **T117-R4 [待联调]** 真实桌面端多轮交互走查：验证 Agent 对话编排、任务进度卡步骤更新、生产/高危二次确认弹窗、AI 治理禁用写工具及审计 JSONL 导出无任何密钥残留。
