# 117 SSH Agent 部署大模型（117-ssh-llm-deploy）测试验收报告

2026-12-24 · 船检（独立验收，不沿用开发自测数字）

- 分支：`Yang-root/117-ssh-llm-deploy`
- 待验收口提交：`bbf6fd4`（规格 `5c03492`、实现 `0ad2ebe`、初审修复 `2f020db`、收口 `bbf6fd4`）
- 基线：`develop@935a7bd`
- 环境：Windows 11 Pro（10.0.26200）· Node v24.21.0 · npm · Python 3.13.15 · Git Bash
- 工作目录：`apps/desktop`（worktree 干净，未推送、未合并 main、未打包发布）

## 结论

**有条件通过。**

- **阶段二（§9.1 本地自动化与隔离验收）全部通过**：类型检查、隔离构建、非集成全量单测、契约与治理一致性、5 类专项测试及离线 Python 模板测试均独立实跑通过，0 失败；未发现阻塞级缺陷。
- **条件**：§9.2 / T117-R1～R4 真机与 GPU 联调、真实桌面走查在当前环境（无真实 NVIDIA GPU 测试机、无真实 Linux/SSH/推理服务）无法执行，**明确记为「待联调」**，不得视为通过；整体发布验收需在补齐这 4 项后再判定。
- 未连接真实业务系统、未调用付费模型、未使用真实凭据；全部测试基于隔离配置、模拟目标与本机 Mock。

## 一、工程门禁（独立实跑）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck`（`tsc --noEmit`） | 通过，0 错误 |
| 隔离构建 | `npm run build`（`tsc --noEmit && electron-vite build`） | 退出码 0。产物：`out/main/index.js` 2,074.66 kB、`out/preload/index.js` 20.01 kB、`out/renderer/index.html` + `index-BSJcKXNq.js` 4,947.66 kB、`index-dg2InlfS.css` 193.67 kB；仅有 3 条既有 `INEFFECTIVE_DYNAMIC_IMPORT` 构建警告（非 117 引入） |
| 非集成全量单测 | `npm test`（`vitest run` v5.1.2） | **210 passed \| 11 skipped（221 文件）；1,953 passed \| 66 skipped（2,019 测试）；0 failed**；耗时 87.35s |
| 跳过项核对 | 对比 `*.integration.test.ts` | 11 个 skipped 文件为既有实机集成测试（数据库/SSH/Docker/发布等）；117 新增测试**无跳过**（`llm-deploy.py.test.ts` 在检测到 Python 时正常执行，非 `describe.skip`） |
| 测试后工作区 | `git status --short` | 干净，测试未产生纳入版本控制的副作用文件 |

## 二、117 专项测试（verbose 实跑，9 文件 57/57 通过）

| 测试文件 | 通过/总数 | 关键覆盖（实测用例名摘要） |
| --- | --- | --- |
| `src/main/services/llm-deploy.model.test.ts` | 5/5 | 固定镜像标签与 `:latest`/无标签/凭据拒绝；一期全面禁 `0.0.0.0` 与 `direct`、Ollama 禁 `servedModelName`、`startupTimeoutSec ≤ 720`；无 Compose v2 硬阻断；vLLM 无 GPU 与多卡超限阻断；Ollama CPU/auto 回落；磁盘/端口/离线目录/网络阻断与 `specHash` 确定性；`modelCacheRoot` 限定 `$HOME` 内；`probe` 前置阻断非法 `hostTokenFile` |
| `src/main/services/llm-deploy.service.test.ts` | 6/6 | 单次消费计划防重放；vLLM 生成 `sk-ow-` 密钥并加密存储；接入 059 且更新活跃提供商不调用同步 `stopIfRunning()`（验证 `stop` 未调用、`deferModelReload` 被调用）；`activate=true` 无 `moduleAdmin` 拒绝、`direct` 拒绝、覆盖非受管提供商拒绝、回执不含明文 Key；确认失败立即清理孤儿密钥；超时/断连转 `manual_takeover` 不重放；自动回滚；新版本回收旧隧道；旧版本记录禁接入 059/停止/卸载；手动回滚成功回执不附带 `recovery`；059 写入成功但 `activate` 失败时关闭隧道并提示；Connector 脱敏不误伤合法路径；启动恢复将残留 `running` 收敛为 `interrupted` |
| `src/main/connectors/llm-deploy.py.test.ts` | 4/4（复跑 1 次仍 4/4，81.87s，稳定） | vLLM `--entrypoint python3` + `/root/.cache/model`、子进程模拟 `>300 KiB` 输出被抑制、`:ro` Token 直挂、`-e VLLM_API_KEY` 且 argv 不含明文 Key、无 `--env-file`/`--api-key`/`--privileged`/`--network=host`、无 `VLLM_USE_MODELSCOPE=true`、verify/stop、日志脱敏 canary；Ollama 原生 `modelscope.cn/` 拉取且不重复拼接前缀、`/api/version` 就绪、共享缓存防误删；Ollama 离线 GGUF 受控最小 Modelfile、`purgeWeights=true` 绝不删 `offlineModelDir`；probe 校验 GPU/ss/hostTokenFile、无 `ss` 严格返回 `unknown`、`modelCacheRoot` 越界 `$HOME` 拒绝、Token 父目录软链（junction）拒绝 `token_symlink`、残留非运行态 `-prev` 安全清理不死锁 |
| `src/main/ai/mcp/llm-deploy-tool.test.ts` | 4/4 | 只读/草稿模式与任务取消信号拦截全部 5 个写工具且未授权目标零执行；`ops_llm_apply` 携带 `rollbackVersion` 时禁用 `ops_llm_rollback` 联动阻断；`ops_llm_verify` 失败触发 `failedProbe` 审计 `error` 与 `acp-outcome` 阻断；**真实调用 `ops_llm_rollback`** 成功回执不附带 `recovery` 且通过 `acpToolFailure`，异常回执全部拦截；`ops_llm_plan` 审计仅记 `{ planId, planHash }` |
| `src/main/ai/mcp/registry.test.ts` | 6/6 | 工具总数 115 → **125**，`llmDeploy: 10`；固定顺序、唯一性、写工具与 `DENIABLE_WRITE_TOOLS` 一致 |
| `src/main/ai/mcp/tool-contract.test.ts` | 1/1 | `manifest` 长度 125；`slice(115)` 恰为 10 个 `ops_llm_*` 且顺序符合规格 |
| `src/main/ai/deployment-governance.test.ts` | 8/8 | 写工具 35 → **40**；全部写工具在解析参数前可禁用、拒绝只记一条审计；审批后策略加严拦截；审计落盘与导出脱敏 |
| `src/main/ai/mask.test.ts` | 10/10 | 新增 `hf_`、`ms-`、`sk-ow-` 令牌脱敏用例通过，既有用例无回归 |
| `src/main/ai/cross-module.test.ts` | 13/13 | 新增“大模型部署意图正确路由，计划与禁止卸载/接入保持只读”；既有 12 项无回归 |

## 三、契约与治理一致性（静态核对 + 测试互证）

| 核对项 | 证据 | 结果 |
| --- | --- | --- |
| 工具顺序与数量 | `registry.ts` 在 `EXPECTED_TOOL_ORDER` 末尾追加 10 个 `ops_llm_*`，`DOMAIN_FACTORIES` 末尾追加 `llmDeploy` | 前 115 项未改动，125 项通过 |
| 前 115 项哈希零变化 | `tool-contract.test.ts.snap` 相对 `935a7bd` 为 **+96 / −0 行**（删除行数 0），新增块位于文件末尾 `@@ -1031,5 +1031,101 @@` | 零变化成立 |
| 114 写工具清单 | `shared/contracts/write-tools.ts` 追加 5 项：`ops_llm_apply` / `ops_llm_stop` / `ops_llm_rollback` / `ops_llm_uninstall` / `ops_llm_register_provider` | 35 → 40 一致 |
| 116 终态契约 | `acp-outcome.ts`：5 写工具入 `deploymentActions`；`ops_llm_verify` 校验 `ok === true`；`stop`/`uninstall`/`register_provider` 校验 `status === 'succeeded' && verified === true`；`apply`/`rollback` 校验 `healthStatus === 'passed' && !recovery` | 与规格 §9.1(2) 一致 |
| 审计入参清空 | `context.ts`：`^ops_(?:lb_|llm_|...)` 命中即 `args='{}'`；5 写工具入 `receiptWrites`；`ops_llm_plan` 入 `_plan` 分支仅记 `{ planId, planHash }`；`ops_llm_verify` 入 `failedProbe` | 一致 |
| 只读复验白名单 | `acp-cycle.ts` `repeatable` 精确追加 `ops_llm_probe` / `ops_llm_status` / `ops_llm_verify` | 一致 |
| 脱敏规则 | `mask.ts` 新增 `LLM_TOKEN`（`hf_`/`ms-`/`sk-ow-`）；`ssh-evidence.ts` 敏感正则同步补齐 | 一致 |
| 跨模块路由 | `cross-module.ts` 补 `卸载`、只读锁、`Ollama`/`vLLM`/`大模型` 关键词与顺序修正；用例通过 | 一致 |

## 四、安全红线与治理核验（独立阅读实现代码）

1. **Scope / 修订 / 取消守卫**：`llm-deploy.tools.ts` 的 `current()` 先 `assertInScope`，再校验 `scopeRevision` 非空与 `taskSignal` 非空且未中止；`writeGuard()` 在审批前后复核 signal、revision、`taskWriteBlock()` 与 `getPolicy()` 禁用项，并在 `includesRollback` 时把 `ops_llm_rollback` 纳入禁用联动。5 写工具均走 `guardedWrite`，只读工具走 `guarded`。
2. **计划单次消费与漂移失效**：`applyLlmDeploy` 在调用审批**之前**即 `pendingPlans.delete(planId)`；审批前后 `ensure()` 复核 `expiresAt` 与重算 `planHash`（含 spec、targetRev、rollbackSpec）；持锁后复核 `targetRev`/`env`/`connectionName` 及 `nextVersion === plan.version`，再 `ensure()` 一次。
3. **主机锁与并发**：`apply`、`stop`、`rollback`、`uninstall`、`register_provider` 均在 `withDeploymentLock` 内执行；锁内重新读取记录并校验 `specHash`/状态，防止 TOCTOU。
4. **059 接入隔离**：`ai-model-settings.service.ts` 仅新增 `saveManagedProvider`（未改既有 IPC/存储契约）：拒绝内置 `MODEL_PRESETS`；对已存在且非本部署 `linkedProviderId` 的 `providerId` 拒绝静默覆盖；命中活跃提供商时调用 `aiEngine.deferModelReload()` 而非同步 `stopIfRunning()`（测试断言 `aiStop` 未调用、`aiDeferReload` 被调用）。`registerLlmProvider` 校验 `activate` 需 `moduleAdmin`、强制 `highRisk: true`，且经 `assertLatestServiceRecord` 禁止旧版本记录接入/停止/卸载。
5. **托管隧道**：`tunnel.service.ts` 新增 `openManagedTunnel` / `closeManagedTunnel` / `isManagedTunnelActive`：`ownerId='managed'` 不耦合 `BrowserWindow`；强制 `expectedRevision` 并解析 SSH 目标；仅监听 `127.0.0.1`；`stop`/`uninstall`/新版本成功以及 `activate` 失败路径均同步关闭隧道；应用退出由既有 `closeAllTunnels()` 回收。
6. **凭据零落盘/零入上下文**：
   - `llm-deploy.py` 未出现 `--env-file`、`--api-key`、`--privileged`、`--network=host`、宿主 `docker.sock` 挂载或 `shell=True`；`subprocess` 统一以 argv 列表执行。
   - 私有仓库 Token 文件校验：非软链、逐级父目录非软链、解析路径在 `$HOME` 内、`O_NOFOLLOW` 打开、`1 ≤ size ≤ MAX_TOKEN_BYTES`，POSIX 下校验属主为当前用户且权限严格 `0600`；仅以 `:ro` 直挂进 `--rm` 短生命周期拉取容器，长驻推理容器不挂载。
   - vLLM 密钥通过 `-e VLLM_API_KEY`（无 `=`）由子进程 `env` 透传，不出现在 argv；主进程生成 `sk-ow-<24B base64url>` 仅存 `safeStorage`（`llm:deploy:<deployId>`）。
   - 审计入参对 `ops_llm_*` 一律清空为 `{}`；`mask.ts` 与 `ssh-evidence.ts` 覆盖 `hf_`/`ms-`/`sk-ow-`；测试断言回执与错误不含明文 Key、日志脱敏 canary、`hf_SecretTokenCanary…` 不进入错误文本。归档 `v<N>.json` 仅存规格与哈希（`0600`），不含密钥；部署记录最多 200 条。
7. **网络绑定**：`bindHost` 仅允许 `127.0.0.1`、`endpointMode` 仅允许 `tunnel`；模板中 Docker 端口发布为 `-p 127.0.0.1:<port>:<containerPort>`，并断言 `bind_host == '127.0.0.1'`。（`llm-deploy.py` 内 vLLM 进程在容器内部监听 `0.0.0.0:8000` 属于容器内绑定，宿主机侧仍只发布回环地址，不构成对外暴露。）
8. **超时与输出上限**：`MAX_STARTUP_TIMEOUT_SEC = 720`，工具 Schema `startupTimeoutSec` 上限 720；模板 `emit()` 将回执限制为 ≤ 32 KiB 单行 JSON，超限收敛 `manual_takeover`；`run_quiet` 后台线程消费 stderr 且在 `finally` 关闭管道，模拟 `>300 KiB` 拉取输出用例通过。
9. **卸载与缓存隔离**：`purgeWeights=true` 仅删除 `$HOME` 内受管缓存根下 `services/<serviceName>` 子目录，并在删除前校验不等于/不包含于 `offlineModelDir`、且无其他受管容器引用该目录；容器删除前校验受管标签（`opswharf.managed=llm-deploy` 等）与 `deploy_id`。
10. **启动恢复**：`recoverInterruptedLlmDeployments()` 将残留 `running` 记录收敛为 `interrupted` + `manual_takeover`，不自动续跑；已接入 `main/index.ts`。

## 五、未覆盖 / 环境限制（如实记录）

- 本次在 **Windows 11** 上执行；`llm-deploy.py` 以模拟 `docker` / `nvidia-smi` / `ss` 与本地 HTTP Mock（`/v1/models`、`/v1/chat/completions`）离线验证，未接触真实 Linux、SSH、Docker 守护进程或推理服务。
- 模板中的 POSIX 专属校验（Token 文件属主 `st_uid == geteuid()` 与 `0600` 权限位，`os.name != 'posix'` 时跳过）**未在 Windows 上实际触发**；符号链接校验使用 Windows junction 用例通过。上述分支需在真实 Linux 主机（T117-R1/R2）复核。
- `-e VLLM_API_KEY` 在远端 Docker Daemon 侧仍可从 `docker inspect` 的环境变量中看到，属规格已声明的“远端 Docker 特权用户信任边界”残留风险，非本期缺陷，但应在真机联调与部署文档中保持提示。
- 未覆盖 Electron 真实桌面渲染与交互路径（审批弹窗二次确认渲染、任务进度卡展示、AI 治理开关 UI、审计 JSONL 导出文件实检），对应 T117-R4。

## 六、待联调项（不计入通过）

| 编号 | 内容 | 状态 |
| --- | --- | --- |
| T117-R1 | 真实 Linux CPU 主机：Ollama Docker 预检 → 计划 → 审批部署 → 模型拉取（Ollama / HF / ModelScope / 离线 GGUF）→ `/v1/models` + 测试推理 → 托管隧道接入 059 并真实问答 | **待联调** |
| T117-R2 | 真实 NVIDIA GPU Linux 主机：vLLM 预检（含无 GPU / 显存不足 / 多卡超限负向）→ 部署 → 验收 → 停止/回滚/卸载 → 接入 059 | **待联调** |
| T117-R3 | 真实故障注入：部署中 SSH 断连、用户取消、显存 OOM 后核对容器现场与 `manual_takeover`，确认不自动重放 | **待联调** |
| T117-R4 | 真实桌面多轮交互走查：任务进度卡、生产/高危二次确认弹窗、AI 治理禁用写工具、审计导出无密钥残留 | **待联调** |

## 七、观察项（不阻塞，无需本期修改）

1. `LLM_TOKEN` 脱敏正则要求 `hf_` / `ms-` / `sk-ow-` 前缀后至少 16 个字符；真实凭据（HF 约 34 字符、`sk-ow-` 为 32 字符 Base64URL）均满足，但极短测试令牌可能不被该正则捕获，后续如需可下调阈值。
2. 仓储单测按 `tasks.md` 约定并入 `llm-deploy.service.test.ts`，无独立 `llm-deploy.repository.test.ts` 文件；启动恢复与归档行为已被服务测试实际覆盖。

## 八、复现命令

```bash
cd apps/desktop
npm run typecheck
npm run build
npm test
npx vitest run \
  src/main/services/llm-deploy.model.test.ts \
  src/main/connectors/llm-deploy.py.test.ts \
  src/main/services/llm-deploy.service.test.ts \
  src/main/ai/mcp/llm-deploy-tool.test.ts \
  src/main/ai/mcp/registry.test.ts \
  src/main/ai/deployment-governance.test.ts \
  src/main/ai/mcp/tool-contract.test.ts \
  src/main/ai/mask.test.ts \
  src/main/ai/cross-module.test.ts --reporter=verbose
```
