# 118 服务器状态监测（118-server-health-monitoring）测试验收报告

2026-12-25 · 船检（独立验收，不沿用开发自测数字）

- 分支：`Yang-root/118-server-health-monitoring`（基线 `develop@2ee0572`）
- 工作区：`G:/down/orca/workspaces/agent运维工具/118-server-health-monitoring`（阶段二全部改动保留在未提交态；按要求本报告**不 commit、不 push**）
- 环境：Windows 11 Pro（10.0.26200）· Node v24.21.0 · Python 3.13.15（管道下 `sys.stdout.encoding=gbk`，`locale.getpreferredencoding=False → cp936`，未设置 `PYTHONUTF8`/`PYTHONIOENCODING`）· Git Bash
- 工作目录：`apps/desktop`
- 验收过程：首轮独立验收发现 1 项阻塞缺陷 F1（`server-health.py` 未强制 UTF-8 输出，2 项单测失败）→ 退码头工匠修复 → 修复后按同一口径独立复测，F1 已闭环。

## 结论

**有条件通过。**

- **阶段二（§9.1 本地自动化与隔离验收）全部通过**：首轮唯一阻塞项 F1 修复后，类型检查、隔离构建、非集成全量单测（212 文件 / 1,962 测试，0 失败、0 跳过）、118 专项与契约 9 组（46/46）及 2 个隔离桌面冒烟均独立实跑通过；首轮其余门禁、契约与 8 组专项在修复前已全部通过，未发现其他缺陷。
- **条件**：§9.2 / `T118-R1～R5` 真实 Linux 主机、NVIDIA GPU、真实桌面会话与长时轮询压测因当前无真机环境无法执行，**如实记为「待联调」**，不计入通过；整体发布验收需补齐后判定。
- 未连接真实业务系统、未调用付费模型、未使用真实凭据；全部测试基于隔离配置、Mock 目标与临时 userData。

## 一、缺陷与修复闭环记录

### F1（首轮阻塞，已修复并复测通过）`server-health.py` 未强制 UTF-8 输出，Windows 实跑 2 项单测失败，非 UTF-8 locale 主机存在回执乱码/解析失败风险

- **首轮现象**（`apps/desktop/src/main/connectors/server-health.py.test.ts`）：
  1. `全 6 类正常采集：含多卡 GPU、线程数、排除 NFS/CIFS/FUSE 挂载、SMART 白名单最多 8 盘、零公网 DNS`（L262）：`expected ... to contain '零公网外联'`，收到 `\ufffd` 乱码；
  2. `socket.getaddrinfo 阻塞 3s 时在 ≤2s 内受控超时返回…`（L332）：`expected ... to contain '本机解析超时（≤1s）'`，收到乱码。
  - 首轮全量非集成：1 failed | 211 passed（212 文件）；2 failed | 1,960 passed（1,962 测试）。
- **首轮根因确认**：`server-health.py` 的 `main()` 与异常分支直接 `sys.stdout.write(json.dumps(out, ensure_ascii=False))`，未重配 UTF-8；本机管道下 Python stdout 为 `gbk`（cp936），测试用 `encoding: 'utf8'` 解码产生乱码。首轮复验设置 `PYTHONUTF8=1` 后 4/4 通过，证实与断言逻辑无关。远端连接器以 `/usr/bin/python3 -I -c` 调用并按 UTF-8 解析 stdout，`-I` 会忽略 `PYTHONUTF8`/`PYTHONIOENCODING`，非 UTF-8 locale 主机存在乱码或 JSON 解析失败风险。
- **修复内容（码头工匠，未提交工作区）**：
  - `server-health.py` 模块顶层对 `sys.stdout`/`sys.stderr` 执行 `reconfigure(encoding='utf-8', errors='replace')`，并新增 `_emit_json()` 优先通过 `sys.stdout.buffer.write(line.encode('utf-8'))` 输出；
  - `server-health.connector.ts` 调用参数改为 `['-I', '-X', 'utf8', '-c', program]`；
  - `server-health.py.test.ts` 在 `spawnSync` 子进程环境中显式移除 `PYTHONUTF8`/`PYTHONIOENCODING`，并补充 `expect(stdout).not.toContain('\ufffd')` 断言。
- **独立复测结果**（命令前 `env -u PYTHONUTF8 -u PYTHONIOENCODING`，进程内环境变量确认为空）：
  - `npx vitest run src/main/connectors/server-health.py.test.ts`：**1 passed（1 文件），4 passed（4 测试），0 failed**，8.93s；
  - 9 组专项与契约：9/9 文件、46/46 测试通过；非集成全量：212/212 文件、1,962/1,962 测试通过；两个冒烟通过。
  - 结论：F1 已闭环，无残留。

## 二、工程门禁（修复后独立复测）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck`（`tsc --noEmit`） | 通过，0 错误 |
| 隔离构建 | `npx electron-vite build --outDir "G:/down/orca/workspaces/agent运维工具/118-server-health-monitoring/apps/desktop/node_modules/.cache/opswharf-118-shipcheck/build"` | 退出码 0。产物：`main/index.js` 2,198.82 kB、`preload/index.js` 20.22 kB、`renderer/index.html` 0.77 kB、`renderer/assets/index-Zwbo9AL5.css` 196.51 kB、`index-CesM2Qxr.js` 5,082.27 kB；3 条既有 `INEFFECTIVE_DYNAMIC_IMPORT` 警告（非 118 引入） |
| 非集成全量单测 | `env -u PYTHONUTF8 -u PYTHONIOENCODING npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3` | **212 passed（212 文件）；1,962 passed（1,962 测试）；0 failed；0 skipped**；耗时 92.78s |
| 118 专项与契约 9 组 | 见下表 | **9 passed（9 文件），46 passed（46 测试），0 failed** |
| 隔离桌面冒烟 1 | `npx electron scripts/smoke-server-health.cjs <隔离构建目录>` | 退出码 0；`PASS 118: server-health view, native SVG, GPU/inode drill-down, 3 linkages, narrow layout` |
| 隔离桌面冒烟 2 | `npx electron scripts/smoke-navigation.cjs <隔离构建目录>` | 退出码 0；`PASS 083` ×2、`PASS 084` ×3、`PASS 085`（其中 `runbooks:runs` 一条预期异常日志为用例设计） |

> 说明：冒烟脚本以 `require(join(resolve(argv[2]), 'main', 'index.js'))` 加载构建产物，构建目录放在 `apps/desktop/node_modules/.cache/`（与开发自测一致的缓存位置并已清理重建），不污染版本控制文件；验收结束时 `git log -1` 仍为 `2ee0572`，未产生任何 commit。

### 118 专项与契约单测明细（`--reporter=verbose` 实跑，修复后）

| 测试文件 | 结果 | 说明 |
| --- | --- | --- |
| `src/main/connectors/server-health.py.test.ts` | 4/4 | F1 修复后全通过（清空 `PYTHONUTF8`/`PYTHONIOENCODING`）：全 6 类正常采集（多卡 GPU、线程数读 `/proc/loadavg` 第 4 段、排除 NFS/CIFS/FUSE、SMART 白名单 ≤8、零公网 DNS 与无 `\ufffd`）；`driver_missing` 受控建议与 `no_gpu`；预算不足跳过增强项与 `>64 KiB` 流式截断；`getaddrinfo` 阻塞 3s 在 ≤2s 内受控超时、`loadavg` 无第 4 段回退 `ps -eL` |
| `src/main/services/server-health.service.test.ts` | 5/5 | 先校验修订再入单飞池、引用计数多订阅者独立取消、全员取消才中止底层；`targetRevision=updatedAt` 与内部 `targetFingerprint` 分离、配置变更/删除即清空趋势环；Connector 建连中止即销毁 `ssh2.Client`、缺 Python 3 同连接降级 `readSshMetrics`；取消后同键重查 `inFlight` 迟到 reject 不误删新任务、`cancelAll` 可中止、同步抛错不残留；4 并发上限、30m/360 点/20 主机 LRU、`getServerHealthHistory` 修订失配校验 |
| `src/main/services/server-health.model.test.ts` | 4/4 | 参数严格白名单；分层清洗不误伤 `ops_admin` / `ops_worker.service` / `oauth2-proxy.service`，自由文本脱敏与注入隔离；`ok` 真值表（`no_gpu`/`driver_missing`/`permission_denied` 为有效结论 `ok=true`；全维度 error 或降级未覆盖 `ok=false`）；GPU/inode 异常 `alertUnsupportedHint`、趋势统计与抽稀 |
| `src/main/ai/mcp/server-health-tool.test.ts` | 2/2 | `read_only` 免审批、审计清空入参并记录 `health:`/`health_trend:` `evidenceRef`；未授权连接/修订失配/任务取消拦截；全维度失败 `ok=false` 触发 `failedProbe` 与 `acpToolFailure`；`repeatable` 支持复验 |
| `src/renderer/src/stores/server-health.store.test.ts` | 2/2 | 默认关闭自动刷新、选中主机采 1 次；链式 `setTimeout`；主动 cancel 不计连续失败，连续 3 次失败（含 `ok=false`）暂停；页面隐藏暂停并取消在途采集；三大联动预填、截断 40 字符、GPU/inode 告警诚实提示 |
| `src/main/ai/mcp/registry.test.ts` | 6/6 | 总工具 125 → **127**，`serverHealth: 2`，其余 17 域计数不变 |
| `src/main/ai/deployment-governance.test.ts` | 8/8 | `WRITE_TOOLS` 保持 **40** 不变；模块能力（20 页/98 能力）零改动通过 |
| `src/main/ai/mcp/tool-contract.test.ts` | 1/1 | 长度 127；前 125 项哈希零变化；新增 `ops_server_health`（write=false）、`ops_server_health_trend`（write=false） |
| `src/main/ai/cross-module.test.ts` | 14/14 | 新增“服务器状态监测关键词命中只读监测提示段，且不破坏概念问答 explainOnly”，既有 13 项无回归 |

## 三、契约与治理红线（静态核对 + 测试互证）

| 核对项 | 证据 | 结果 |
| --- | --- | --- |
| 前 125 项工具零变化 | `tool-contract.test.ts.snap` 相对 `2ee0572` 为 **+16 / −0 行**、删除行 0，仅末尾追加 2 个只读工具 | 成立 |
| 工具注册 | `registry.ts` 末尾追加 `ops_server_health`、`ops_server_health_trend`，`DOMAIN_FACTORIES` 末尾追加 `serverHealth`；`registry.test.ts` 改 125→127 | 一致 |
| 114 写工具与页面 | `shared/contracts/write-tools.ts` 未修改；`ai/mcp/modules/gateway.ts` 未修改；`deployment-governance.test.ts` 8/8 通过 | 40 项 / 20 页 / 98 能力零变化 |
| `repeatable` | `acp-cycle.ts` 精确追加 `ops_server_health`、`ops_server_health_trend` | 一致 |
| 审计与失败探针 | `context.ts`：入参清空正则纳入 `server_`；`failedProbe` 纳入 `ops_server_health`；`summarizeToolOutcome` 取两工具 `summary` | 与规格 §6.3 一致 |
| 跨模块提示 | `cross-module.ts` 在 `explainOnly` 早退后新增独立只读监测提示段，要求如实说明缺失/无 GPU/降级、禁止编造、安装驱动需走受控审批 | 一致 |
| IPC 与 Preload | `server-health.controller.ts` 仅 3 个通道（`snapshot`/`history`/`cancel`），经 `guardIpc(ipcMain, isTrustedSenderFrame)` 注册；`preload/index.ts` 白名单仅 `snapshot`/`history`/`cancel`；`ownerId = win:<event.sender.id>`；错误经 `maskSensitive` 截断 240 字符 | 一致 |
| 生命周期回收 | `main/index.ts`：`win.on('closed')` 调 `cancelServerHealthByOwner`，`app.on('before-quit')` 调 `cancelAllServerHealth()` | 一致 |

## 四、重点收口项与安全红线核验（独立阅读实现）

1. **双入口同源**：`server-health.controller.ts` 与 `server-health.tools.ts` 均调用 `server-health.service.ts` 的 `collectServerHealth` / `getServerHealthHistory` / `cancelServerHealthByOwner`；采集模板、清洗与趋势环只有一套。
2. **面板归属与只读、轮询规则**：`navigation.ts` 将「服务器监测」挂入「监控与事件」组，未新增一级导航；store 默认 `intervalMs=0`（自动刷新关闭），`pollTimer = setTimeout(...)` 链式调度（无 `setInterval`）；`snapshot.ok === false` 与抛错分支均累加 `consecutiveFailures` 并在达到 3 次且轮询开启时 `intervalMs:0, pausedReason:'failures'`；主动取消（AbortError）不计失败；页面隐藏暂停并取消订阅；`smoke-server-health.cjs` 断言零直接写按钮、点击总览卡下钻、磁盘卡含 inode、SVG 趋势、三大联动与窄屏无横向溢出。
3. **单飞与竞态**：service 测试覆盖“先 `resolveSshTarget` 再入单飞池”、按 `targetFingerprint` 建键、订阅者独立取消与全员取消才中止底层、`inFlight` 取消后同键重查迟到 reject 不误删、同步抛错不残留、全局并发 ≤4、`cancelAllServerHealth()` 可中止。
4. **超时与采集保护**：`socket.getaddrinfo` 放在 `daemon=True` 线程并受 `min(1.0, max(0.2, remaining()))` 超时约束（用例实测 1.3s 内返回，降级写 `missing[]`）；`TOTAL_BUDGET_SEC = 12.0` 总截止预算；`MAX_SMART_DISKS = 8`；`/proc/mounts` 排除 `nfs`/`smb`/`cifs`/`fuse`/`autofs` 及伪文件系统；线程数优先读 `/proc/loadavg` 第 4 段，回退 `ps -eL` 与 `/proc/*/status`。
5. **零公网外联与零 cmdline**：模板中无 `http(s)://` 请求，`getaddrinfo` 仅用于 `localhost` 与本机 `hostname`；进程采集仅 `ps -eo ...,comm=` 与 `ps -eL`，未见 `cmdline` / `/proc/*/args`；未见 `sudo` / `su`。
6. **分层清洗**：`server-health.model.ts` 结构化标识字段（主机名、OS、网卡名、设备/挂载点、`comm`、systemd 单元名、GPU 型号等）走控制字符剥离 + 长度截断 + `maskSensitive()`，自由文本走 `sshEvidence()` 并标记 `untrusted`；测试确认 `ops_admin`、`ops_worker.service`、`oauth2-proxy.service` 不被误伤。
7. **缺 Python 3 降级**：`server-health.connector.ts` 在同一 `ssh2.Client` 内复用 `readSshMetrics(client)`，与 `server-health.service.test.ts` / `server-health.model.test.ts` 的 `ok` 真值表断言一致。
8. **输出编码（F1 修复后）**：模板顶层重配 `stdout`/`stderr` 为 UTF-8，`_emit_json()` 优先写 `sys.stdout.buffer` 的 UTF-8 字节；连接器补 `-X utf8`；模板测试在清空 `PYTHONUTF8`/`PYTHONIOENCODING` 的干净环境通过并断言输出不含 `\ufffd`。

## 五、未覆盖 / 环境限制（如实记录）

- 本次仅在 **Windows 11** 实跑；Python 模板以 Mock 的 `/proc`、`/sys`、`/etc`、`ps`/`ss`/`ip`/`nvidia-smi`/`smartctl`/`systemctl` 等 shim 验证，未接触真实 Linux 主机、真实 SSH、真实 GPU 或真实 systemd。
- 模板中依赖 POSIX 语义的路径（真实 `/proc/mounts` 过滤、真实 `ps -eL`、真实 `nvidia-smi` 输出、`ss -lntup` 进程名、SMART/RAID/LVM 实机输出、`timedatectl`/`chronyc`）只在 Mock 下验证。
- 两个桌面冒烟均为隔离 Electron 会话 + Mock IPC，不覆盖真实模型多轮对话、真实保存巡检/告警配置到磁盘后的重启恢复。
- Windows 下 `ps` 等 shim 以 `.cmd` 实现，与 Linux 行为存在差异；已通过清空 `PYTHONUTF8`/`PYTHONIOENCODING` 与 `\ufffd` 断言规避本机编码环境差异。

## 六、待联调项（不计入通过）

| 编号 | 内容 | 状态 |
| --- | --- | --- |
| T118-R1 | 真实 Linux CPU 主机（Ubuntu / Debian / Rocky）：6 类全量采集（单核 CPU、磁盘 I/O、网卡速率、线程数、零公网外联本地 DNS 检查）、无 GPU 如实说明及非 root 受限项降级 | **待联调** |
| T118-R2 | 真实 NVIDIA GPU Linux 主机（单卡及多卡）：驱动/CUDA、利用率、显存、温度、功耗/风扇、ECC、GPU 进程采集，并与 117 Ollama/vLLM 服务联测面板数值与 Agent 证据一致性 | **待联调** |
| T118-R3 | 真实无驱动 NVIDIA 主机 / 无 Python 3 最小 Linux 主机：`driver_missing` 受控建议展示与同连接 `readSshMetrics` 降级回退 | **待联调** |
| T118-R4 | 真实桌面端长时链式轮询压测（5s/10s ≥ 10 分钟）：切主机、切换视图、最小化窗口、断网恢复时轮询暂停/恢复，确认远端无僵尸进程与 SSH 连接泄漏 | **待联调** |
| T118-R5 | 真实 AI 会话与三大联动走查：「让 Agent 分析」同源取证与多主机汇总一致性；「创建定时巡检」「设置告警阈值」完整保存闭环 | **待联调** |

## 七、观察项（不阻塞）

1. 修复后 `server-health.connector.ts` 调用参数为 `/usr/bin/python3 -I -X utf8 -c <program>`；`-I` 仍会忽略 `PYTHONUTF8` 等环境变量，UTF-8 由模板顶层重配置、`sys.stdout.buffer` 输出与 `-X utf8` 双保险保证，真机联调（T118-R1/R3）时建议顺带确认非 UTF-8 locale 下的中文回执可读。

## 八、复现命令

```bash
cd "G:/down/orca/workspaces/agent运维工具/118-server-health-monitoring/apps/desktop"

# 门禁（清空 Python 编码环境变量，clean Windows 语义）
npm run typecheck
npx electron-vite build --outDir "G:/down/orca/workspaces/agent运维工具/118-server-health-monitoring/apps/desktop/node_modules/.cache/opswharf-118-shipcheck/build"
env -u PYTHONUTF8 -u PYTHONIOENCODING npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3

# 118 专项与契约 9 组
env -u PYTHONUTF8 -u PYTHONIOENCODING npx vitest run \
  src/main/connectors/server-health.py.test.ts \
  src/main/services/server-health.service.test.ts \
  src/main/services/server-health.model.test.ts \
  src/main/ai/mcp/server-health-tool.test.ts \
  src/renderer/src/stores/server-health.store.test.ts \
  src/main/ai/mcp/registry.test.ts \
  src/main/ai/deployment-governance.test.ts \
  src/main/ai/mcp/tool-contract.test.ts \
  src/main/ai/cross-module.test.ts --reporter=verbose

# 隔离桌面冒烟
npx electron scripts/smoke-server-health.cjs "G:/down/orca/workspaces/agent运维工具/118-server-health-monitoring/apps/desktop/node_modules/.cache/opswharf-118-shipcheck/build"
npx electron scripts/smoke-navigation.cjs "G:/down/orca/workspaces/agent运维工具/118-server-health-monitoring/apps/desktop/node_modules/.cache/opswharf-118-shipcheck/build"
```
