# 117 任务跟踪（117-ssh-llm-deploy）

> 说明：当前仅执行**阶段一（规格三件套）**；阶段二任务待「灯塔」评审通过后启动；无真实 GPU 测试机，真机验证项明确标为「待联调」；`test-report.md` 留给「船检」，本阶段不创建。

## 阶段一：规格三件套

| 编号 | 任务内容与完成标准 | 产出路径 | 状态 |
|---|---|---|---|
| T117-0 | 核对 `develop@935a7bd` 基线与 059/106/109/114/116 代码实现；编写并提交规格三件套，梳理范围冲突与待「灯塔」确认项 | `specs/117-ssh-llm-deploy/{spec.md,plan.md,tasks.md}` | 已完成（待灯塔评审） |

## 阶段二：核心实现与本地自动化验证（待评审通过后启动）

| 编号 | 任务内容与完成标准 | 涉及路径 | 验证方式 | 状态 |
|---|---|---|---|---|
| T117-1 | 定义共享契约类型与 114 写工具清单同步；`shared/api.ts` 导出新类型，不改动既有接口签名 | `shared/contracts/llm-deploy.ts`<br>`shared/contracts/write-tools.ts`<br>`shared/api.ts` | `npm run typecheck` | 待阶段二 |
| T117-2 | 实现纯模型校验与支持矩阵评估：参数白名单、镜像/模型名正则、vLLM 无 GPU 硬阻断、Ollama CPU/GPU/auto 判定、计划哈希与审批预览文案 | `main/services/llm-deploy.model.ts`<br>`main/services/llm-deploy.model.test.ts` | 单元测试（正/负向全覆盖） | 待阶段二 |
| T117-3 | 实现持久化仓储：原子串行读写 `llm-deployments.json`、版本归档 `v<N>.json`（`0600`，无明文密钥）、启动中断恢复 `recoverInterruptedLlmDeployments()` 并接入 `main/index.ts` | `main/models/llm-deploy.repository.ts`<br>`main/index.ts` | 仓储单测（并发写、损坏兜底、中断恢复） | 待阶段二 |
| T117-4 | 编写固定 Python 远端执行模板 `llm-deploy.py` 与 `llm-deploy.connector.ts`：stdin JSON、无 shell、OS/GPU/Toolkit/磁盘/端口/白名单网络预检、HF/ModelScope/离线目录拉取（短生命周期容器隔离 Token）、标签受管容器启停卸载、`/v1/models` + 测试推理健康检查、日志脱敏 | `main/connectors/llm-deploy.py`<br>`main/connectors/llm-deploy.connector.ts`<br>`main/connectors/llm-deploy.py.test.ts` | 离线模板校验测试（Mock `docker`/`nvidia-smi`/HTTP 服务） | 待阶段二 |
| T117-5 | 实现主进程部署服务：短期计划池（TTL 5m、单次消费）、目标修订与策略二次复核、复用 `withDeploymentLock` 主机锁、自动/手动回滚、超时/取消/断连收敛 `manual_takeover`、vLLM 随机密钥加密存储与 `ops_llm_register_provider` 接入 059（复用 `aiModelSettingsService` 与 `tunnel.service`） | `main/services/llm-deploy.service.ts`<br>`main/services/llm-deploy.service.test.ts` | 服务层单测（锁互斥、单次消费、漂移失效、回滚、未知转人工、059 接入、密钥零泄露） | 待阶段二 |
| T117-6 | 注册 10 个 `ops_llm_*` MCP 工具并完成全链路联动：`registry.ts` 末尾追加、`context.ts` 审计入参清空与 `receiptWrites`、`acp-outcome.ts` 终态核验、`acp-cycle.ts` 只读复验、`cross-module.ts` 意图路由与提示、`mask.ts` / `ssh-evidence.ts` 追加 HF/ModelScope 令牌脱敏 | `main/ai/mcp/tools/llm-deploy.tools.ts`<br>`main/ai/mcp/registry.ts`<br>`main/ai/mcp/tools/context.ts`<br>`main/ai/agent-task/acp-outcome.ts`<br>`main/ai/agent-task/acp-cycle.ts`<br>`main/ai/cross-module.ts`<br>`main/ai/mask.ts`<br>`main/services/ssh-evidence.ts` | `llm-deploy-tool.test.ts` + 更新 `registry.test.ts` / `tool-contract.test.ts` / `deployment-governance.test.ts` | 待阶段二 |
| T117-7 | 本地全量门禁与隔离冒烟：运行 `npm run typecheck`、非集成全量单测、离线模板校验、隔离 `userData` 构建与 AI 治理写工具开关/审计导出走查，确认既有 115 工具与 059/106/109/114/116 无回归 | 全仓非集成测试与隔离构建 | `typecheck` + vitest + 隔离构建 | 待阶段二 |

## 阶段三：真机与 GPU 联调（待联调）

> 因当前无真实 NVIDIA GPU 测试机，以下联调项明确留作「待联调」，不得以 Mock 测试替代；完成后由「船检」在 `specs/117-ssh-llm-deploy/test-report.md` 归档验收证据。

- [ ] **T117-R1 [待联调]** 真实 Linux CPU 主机：Ollama Docker 预检 → 计划 → 审批部署 → 模型拉取（Ollama / HF / ModelScope / 离线目录）→ `/v1/models` + 测试推理验收 → 一键接入 059 并发起真实问答。
- [ ] **T117-R2 [待联调]** 真实 NVIDIA GPU Linux 主机（含驱动 + `nvidia-container-toolkit`）：vLLM Docker 预检（含无 GPU / 显存不足负向对照）→ 计划 → 审批部署 → `/v1/models` + 测试推理验收 → 停止 / 回滚 / 卸载全链路验证 → 接入 059。
- [ ] **T117-R3 [待联调]** 真实故障注入演练：部署中 SSH 断连、用户中途取消、显存 OOM 失败后核实容器现场与 `manual_takeover` 状态、禁止自动重放。
- [ ] **T117-R4 [待联调]** 真实桌面端多轮交互走查：验证 Agent 对话编排、任务进度卡步骤更新、生产环境二次确认弹窗、AI 治理禁用写工具及审计 JSONL 导出无任何密钥残留。
