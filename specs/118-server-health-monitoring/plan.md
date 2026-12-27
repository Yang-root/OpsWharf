# 118 实施计划（118-server-health-monitoring）

> 状态：阶段一复审收敛版（已逐项闭合「灯塔」6 项必改项、5 项建议项及 Q1–Q7 拍板口径）  
> 关联规格：[spec.md](./spec.md)  
> 基线：`Yang-root/118-server-health-monitoring` @ `2ee0572`  
> 分层红线：`View → Controller → Service → Model → Connector` 单向依赖；渲染层只经 preload 白名单 IPC 访问主进程。

## 1. 总体架构与分层映射

```text
[View / Renderer]
  components/server-health/ServerHealthView.tsx (唯一新增视图，挂载于「监控与事件」导航组)
    ├─ ServerHealthToolbar.tsx (React Aria Select/SegmentedControl/Tooltip + 三大联动入口)
    ├─ ServerHealthOverviewCards.tsx (5 张可点击下钻总览卡 + 磁盘最高容量/inode + 原生 SVG Sparkline)
    ├─ ServerHealthTrendChart.tsx (近 30 分钟原生 SVG 多序列趋势图，零第三方图表库)
    └─ ServerHealthDetailSections.tsx (CPU/GPU/内存/磁盘/网络/进程含线程数 6 类分项卡片)
  stores/server-health.store.ts (链式 setTimeout 轮询、主动 cancel 不计连续失败、可见性暂停、三大联动)
        │  仅通过 preload 白名单 IPC：serverHealth:snapshot / history / cancel + connections:list
        ▼
[Preload]
  preload/index.ts (暴露 window.api.serverHealth，白名单封装，零 ipcRenderer 透传)
        │
        ▼
[Controller]
  main/controllers/server-health.controller.ts (透传 event.sender.id 作为 ownerId，guardIpc 保护，入参校验与错误收口)
        │                                             ▲
        │                                             │ 同源共用（同一 Service 与模型公式）
        │                                  [AI 运行时 & MCP 只读工具层]
        │                                    ai/mcp/tools/server-health.tools.ts (+2 只读工具)
        │                                    ai/mcp/registry.ts (末尾追加 serverHealth 域，125 → 127)
        │                                    ai/mcp/tools/context.ts (审计清空入参 + failedProbe + 摘要)
        │                                    ai/agent-task/acp-cycle.ts (repeatable 追加 2 只读工具)
        │                                    ai/cross-module.ts (独立只读服务器监测提示段)
        ▼                                             │
[Service 层 — 双入口同源核心] ◄───────────────────────┘
  main/services/server-health.service.ts
    - 先 resolveSshTarget(connectionId, expectedRevision) 再入单飞池（单飞键含 targetFingerprint）
    - 引用计数订阅制（各调用方独立 AbortSignal；cancel 仅取消指定 ownerId；全员取消或 15s 超时才中止底层）
    - 全局并发上限 ≤ 4；win.on('closed') 与 before-quit 清理在途采集
    - 30 分钟内存环形缓冲（内部保存 targetFingerprint 校验失效，对外 targetRevision = connection.updatedAt）
  main/services/server-health.model.ts (纯函数：入参校验、ok 真值表、分层清洗、异常判定、趋势抽稀、摘要与 GPU 建议)
        │
        ▼
[Connector 层 — 纯基础设施适配，不反向依赖 Service]
  main/connectors/server-health.connector.ts
    - 仅接收 SshTarget 与 AbortSignal；建连与执行共用 15s AbortController，中止即销毁 ssh2.Client
    - 缺 Python 3 时在同一 ssh2.Client 内降级复用 readSshMetrics(client)；严格 64 KiB JSON 校验
  main/connectors/server-health.py
    - 固定 Linux Python 3 只读模板：12s 总截止时钟、Popen 流式 max_bytes 截断、300ms 差分、
      /proc/mounts 排除 nfs*/cifs/smb*/fuse*/autofs/伪文件系统、smartctl 物理盘白名单 ≤8 盘、零公网外联、零 cmdline
  复用：main/connectors/deployment-executor.ts、main/connectors/ssh.connector.ts (connectSshClient / readSshMetrics)
```

## 2. 现有实现核对（复用 / 联动 / 零改动保护）

### 2.1 强制复用与精确联动清单

| 复用/联动对象 | 现有文件路径 | 复用方式 / 精确改动点 |
|---|---|---|
| SSH 目标解析与凭据隔离 | `apps/desktop/src/main/services/ssh.service.ts` | 复用 `resolveSshTarget(connectionId, expectedRevision)`；入单飞池前必先调用以核对连接存在、SSH 类型与 `connection.updatedAt === expectedRevision` |
| 连接内部指纹 | `apps/desktop/src/main/services/deploy.service.ts` | 复用 `deployTargetRevision(connection)` 作为主进程内部 `targetFingerprint`（单飞键 + `HostTrendRing` 缓存失效判定）；对外 `targetRevision` 统一输出 `connection.updatedAt` |
| 连接仓储核对 | `apps/desktop/src/main/models/connection.repository.ts` | `getServerHealthHistory()` 与 `ops_server_health_trend` 读取内存环前查 `readConnections()` 验证连接存在、`type === 'ssh'`、`updatedAt` 与内部 `targetFingerprint` |
| SSH 执行器与同连接降级 | `apps/desktop/src/main/connectors/deployment-executor.ts`<br>`apps/desktop/src/main/connectors/ssh.connector.ts` | 复用 `connectSshClient`、`sshDeploymentExecutor(client).run('/usr/bin/python3', ['-I', '-c', program], ...)`；缺 Python 3 时在同一已建连 `ssh2.Client` 上直接调用 `readSshMetrics(client)` |
| 基础指标同口径公式 | `apps/desktop/src/shared/host-metrics.ts` | 复用 `hostIndicators` / `hostPercent` / `nonnegative` / `coreCount` / `displayPercent` |
| 分层脱敏与隔离 | `apps/desktop/src/main/ai/mask.ts`<br>`apps/desktop/src/main/services/ssh-evidence.ts` | 结构化标识字段仅剥离控制/双向字符 + 截断 + `maskSensitive()`；自由文本字段统一走 `sshEvidence()` |
| 共享类型与桌面 API | `apps/desktop/src/shared/api.ts`<br>`apps/desktop/src/shared/contracts/desktop.ts`<br>`apps/desktop/src/preload/index.ts` | `api.ts` 导出 `contracts/server-health`；`DesktopApi` 新增 `serverHealth: ServerHealthApi`；`preload/index.ts` 白名单暴露 3 个方法（注：现网无 `preload/index.d.ts`，由 `renderer/src/env.d.ts` 消费 `DesktopApi`） |
| 主进程注册与生命周期清理 | `apps/desktop/src/main/index.ts` | 1）注册 `registerServerHealthController(ipc)`；<br>2）`win.on('closed')` 调用 `cancelServerHealthByOwner(ownerId)`；<br>3）`app.on('before-quit')` 调用 `cancelAllServerHealth()` |
| MCP 注册表 | `apps/desktop/src/main/ai/mcp/registry.ts` | 在 `DOMAIN_FACTORIES` 追加 `{ domain: 'serverHealth', create: createServerHealthTools }`；在 `EXPECTED_TOOL_ORDER` 末尾（第 125 项后）追加 `'ops_server_health'`、`'ops_server_health_trend'`（`125 → 127`） |
| 审计与工具上下文 | `apps/desktop/src/main/ai/mcp/tools/context.ts` | 1）`guarded()` 审计入参正则补 `server_`（自动捕获 `health:<uuid>` / `health_trend:<uuid>`）；<br>2）`failedProbe` 纳入 `name === 'ops_server_health'`；<br>3）`summarizeToolOutcome()` 补充 `ops_server_health` 与 `ops_server_health_trend` 摘要 |
| ACP 可复验与意图提示 | `apps/desktop/src/main/ai/agent-task/acp-cycle.ts`<br>`apps/desktop/src/main/ai/cross-module.ts` | `repeatable` 追加 `'ops_server_health'`、`'ops_server_health_trend'`；`cross-module.ts` 在 `explainOnly` 早退之后新增独立只读服务器监测提示段（正则覆盖 `服务器\|主机\|GPU\|显存\|显卡\|nvidia\|OOM\|inode\|网卡\|流量\|负载\|CPU\|内存\|磁盘\|监测\|健康`） |
| 导航、高亮与视图挂载 | `apps/desktop/src/renderer/src/stores/ui.store.ts`<br>`apps/desktop/src/renderer/src/components/layout/navigation.ts`<br>`apps/desktop/src/renderer/src/components/layout/IconRail.tsx`<br>`apps/desktop/src/renderer/src/App.tsx` | `AppView` 新增 `'server-health'`；`Destination` 新增 `scheduled`/`alerts` 的 `prefill` 分支；`navigation.ts` 归入 `监控与事件` 组；`IconRail.tsx` 行 99 将 `'prefill'` 归入按 `view` 高亮；`App.tsx` 挂载 `<ServerHealthView />` |
| 三大联动目标复用 | `apps/desktop/src/renderer/src/stores/ai.store.ts`<br>`apps/desktop/src/renderer/src/components/scheduled/{ScheduledView,ScheduledTaskDialog}.tsx`<br>`apps/desktop/src/renderer/src/components/alerts/{AlertsView,AlertRuleDialog}.tsx` | 「让 Agent 分析」复用 `handoff()`；「创建定时巡检」与「设置告警阈值」消费 `Destination.prefill` 并传入弹窗可选 `initialPrefill`（名称 `.slice(0, 40)`，GPU/inode 告警诚实提示仅支持 4 项基础指标） |
| BoardUI 基础组件 | `apps/desktop/src/renderer/src/components/ui/{Select,SegmentedControl,Tooltip}.tsx` | 直接复用现有 React Aria 封装组件，零第三方图表库 |

### 2.2 明确零改动保护清单（契约红线）

- `apps/desktop/src/shared/contracts/write-tools.ts`：保持 **40** 项写工具零改动。
- `apps/desktop/src/main/ai/mcp/tools/ssh.tools.ts`（`ops_ssh_metrics` 等）、`maintenance.tools.ts`（`ops_host_overview` 等）、`modules/gateway.ts`（20 页 / 98 能力）：全部零改动，保证 `tool-contract.test.ts` 前 **125** 项工具哈希零变化，`deployment-governance.test.ts` 断言零变化。
- `apps/desktop/src/shared/contracts/alerts.ts` 与 `inspection-templates.ts`：一期零改动（保持 4 项 SSH 告警指标与 `ssh-host-metrics` 模板不变）。
- `apps/desktop/src/main/connectors/ssh.connector.ts`：既有 `readSshMetrics` 与 256 KiB 限制保持不变。

## 3. 文件影响清单（阶段二交付范围）

### 3.1 新增文件

| 文件路径 | 层级 | 职责 |
|---|---|---|
| `apps/desktop/src/shared/contracts/server-health.ts` | Shared | 6 类采集指标（含 `process.threadCount`、`disk.maxInodeUsedPercent`）、缺失项、异常项、快照、30 分钟趋势点与 IPC/API 类型 |
| `apps/desktop/src/main/connectors/server-health.py` | Connector | 固定 Linux Python 3 只读探测模板（12s 截止时钟、`Popen` 流式截断、300ms 差分、白名单物理盘、排除网络/伪挂载、零公网外联、零 cmdline、单行 JSON ≤ 64 KiB） |
| `apps/desktop/src/main/connectors/server-health.connector.ts` | Connector | 纯连接器：建连与执行共用 15s `AbortController`、中止即销毁 `ssh2.Client`、同连接 `readSshMetrics(client)` 降级、64 KiB 严格校验 |
| `apps/desktop/src/main/services/server-health.model.ts` | Service (Pure) | 参数白名单校验、`ok` 真值表判定、分层清洗（结构化标识 vs 自由文本）、异常判定、趋势聚合抽稀、摘要与 GPU 建议 |
| `apps/desktop/src/main/services/server-health.service.ts` | Service | 双入口同源核心、先校验再入单飞池、引用计数多订阅者取消、ownerId 隔离、全局并发 ≤ 4、30 分钟内存环（`targetFingerprint` 失效） |
| `apps/desktop/src/main/controllers/server-health.controller.ts` | Controller | 注册 `serverHealth:snapshot` / `history` / `cancel`，透传 `event.sender.id` |
| `apps/desktop/src/main/ai/mcp/tools/server-health.tools.ts` | AI / MCP | 注册 `ops_server_health`（`health:<uuid>`）与 `ops_server_health_trend`（`health_trend:<uuid>`，含 `summary`） |
| `apps/desktop/src/renderer/src/stores/server-health.store.ts` | Renderer Store | 主机选择、链式 `setTimeout` 轮询、主动 `cancel` 不计入连续失败、请求序防竞态、三大联动方法 |
| `apps/desktop/src/renderer/src/components/server-health/ServerHealthView.tsx` | View | 服务器监测主页面（可见性监听、空态/降级态/错误态、下钻锚点与布局装配） |
| `apps/desktop/src/renderer/src/components/server-health/ServerHealthToolbar.tsx` | View | 顶部工具栏（SSH 主机选择、手动刷新、默认关闭的 5s/10s/30s/关闭分段控件、状态与三大联动按钮） |
| `apps/desktop/src/renderer/src/components/server-health/ServerHealthOverviewCards.tsx` | View | 5 张可点击下钻总览卡（磁盘卡同时展示最高容量与最高 inode）+ 原生 SVG Sparkline |
| `apps/desktop/src/renderer/src/components/server-health/ServerHealthTrendChart.tsx` | View | 原生 SVG 30 分钟多序列趋势图（维度/窗口切换、明暗主题、悬停 `<title>` 精确读数） |
| `apps/desktop/src/renderer/src/components/server-health/ServerHealthDetailSections.tsx` | View | CPU/GPU/内存/磁盘/网络/进程（含线程数）6 类分项详情卡片 |
| `apps/desktop/src/main/connectors/server-health.py.test.ts` | Test | 离线 Python 模板单测（含 12s 预算、物理盘白名单 ≤8、`nfs*/cifs/fuse/autofs` 排除、零公网外联、`Popen` 流式截断、线程数与多卡 GPU） |
| `apps/desktop/src/main/services/server-health.model.test.ts` | Test | `ok` 真值表、分层清洗（结构化标识不被 `sshEvidence` 误伤）、异常规则、趋势抽稀与 GPU 建议单测 |
| `apps/desktop/src/main/services/server-health.service.test.ts` | Test | 先校验再入单飞、引用计数独立取消、ownerId 隔离、建连中止销毁 `ssh2.Client`、同连接降级、`targetRevision`/`targetFingerprint` 分离与 30 分钟内存环单测 |
| `apps/desktop/src/main/ai/mcp/server-health-tool.test.ts` | Test | 2 个只读工具契约、`ops_server_health_trend` 权限与连接核对、`evidenceRef` 正则匹配、`summary`、只读/草稿放行、审计与 `repeatable` 单测 |
| `apps/desktop/src/renderer/src/stores/server-health.store.test.ts` | Test | 链式 `setTimeout` 轮询、主动取消不计入连续失败 3 次暂停、切主机/隐藏暂停、预填 40 字符截断与 GPU/inode 告警提示单测 |
| `apps/desktop/scripts/smoke-server-health.cjs` | Smoke | 隔离桌面走查脚本（导航挂载、零凭据、可点击下钻卡片、原生 SVG、无 GPU/降级态、三大联动与 `IconRail` 高亮、明暗主题与窄屏） |

### 3.2 修改文件（最小范围联动）

- `apps/desktop/src/shared/api.ts`、`apps/desktop/src/shared/contracts/desktop.ts`
- `apps/desktop/src/preload/index.ts`
- `apps/desktop/src/main/index.ts`（控制器注册 + `win.on('closed')` / `before-quit` 清理）
- `apps/desktop/src/main/ai/mcp/registry.ts`、`apps/desktop/src/main/ai/mcp/tools/context.ts`
- `apps/desktop/src/main/ai/agent-task/acp-cycle.ts`、`apps/desktop/src/main/ai/cross-module.ts`
- `apps/desktop/src/main/ai/mcp/registry.test.ts`、`tool-contract.test.ts`、`__snapshots__/tool-contract.test.ts.snap`、`apps/desktop/src/main/ai/cross-module.test.ts`
- `apps/desktop/src/renderer/src/stores/ui.store.ts`、`components/layout/navigation.ts`、`components/layout/IconRail.tsx`、`App.tsx`
- `apps/desktop/src/renderer/src/components/scheduled/{ScheduledView,ScheduledTaskDialog}.tsx`
- `apps/desktop/src/renderer/src/components/alerts/{AlertsView,AlertRuleDialog}.tsx`
- `apps/desktop/scripts/smoke-navigation.cjs`（`views` 补 `服务器监测: 'server-health'` + `overrides` Mock `serverHealth:*`）

## 4. 关键技术设计细节

### 4.1 固定 Python 3 只读模板 `server-health.py`

1. **12s 总截止预算与流式 `Popen` 截断**：
   - 入口记录 `DEADLINE = time.monotonic() + 12.0`；提供 `remaining()` 计算剩余秒数。
   - `run_ro(argv, timeout=2.5, max_bytes=32768)` 先计算 `eff_timeout = min(timeout, remaining())`，若 `eff_timeout < 0.3` 直接抛出 `BudgetExceeded` 由调用处记入 `missing[]`（`code: 'timeout'`）。
   - 子进程使用 `subprocess.Popen(argv, shell=False, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'})`，通过受限循环/后台读取线程流式读取 `stdout` 最多 `max_bytes` 字节，超限即停止累积并在超时或结束时 `proc.kill()` + `finally` 显式关闭 `proc.stdout`/`proc.stderr`，既防止远端大输出爆内存，也保证真超时可打断。
2. **内部 300ms 差分采样**：当 `sections` 含 `cpu`/`disk`/`network` 时记录 t0 的 `/proc/stat`、`/proc/diskstats`、`/proc/net/dev`，穿插执行静态文件/命令采集，不足 300ms 补足等待再读 t1 算差分速率。
3. **僵死挂载防护与物理盘白名单**：
   - 解析 `/proc/mounts` 时强制过滤排除网络与虚拟文件系统：`nfs*`、`cifs`、`smb*`、`fuse*`、`autofs`、`tmpfs`、`devtmpfs`、`proc`、`sysfs`、`devpts`、`overlay`、`squashfs`、`cgroup*`、`tracefs`、`debugfs`、`securityfs`、`pstore`、`mqueue`、`hugetlbfs`、`configfs`、`bpf`、`ramfs`，仅对真实本地文件系统调用 `os.statvfs` 获取容量与 `inode`。
   - `smartctl` 仅枚举 `/sys/block/` 中名称匹配 `^(?:sd[a-z]+|nvme\d+n\d+|vd[a-z]+|hd[a-z]+|xvd[a-z]+)$` 的物理块设备，按名称排序取前 **8** 盘；预算不足（`< 1.5s`）自动跳过剩余盘并记录 `missing[]`。
4. **GPU 四态检测与零公网外联 DNS**：
   - 先读 `/sys/bus/pci/devices/*/vendor`（`0x10de`）判断 NVIDIA 硬件，再执行 `nvidia-smi` 精准区分 `available` / `no_gpu` / `driver_missing` / `permission_denied` / `error`。
   - DNS 检查仅读 `/etc/resolv.conf`（解析 `nameserver` 列表）并对本机 `socket.gethostname()` 与 `'localhost'` 执行 ≤1s 本地 `getaddrinfo`，**严禁发任何公网查询**。
5. **进程与线程采集**：`ps -eo pid,ppid,user,stat,pcpu,pmem,rss,comm --no-headers` 仅采短名 `comm`（零 `cmdline`）；线程总数通过 `ps -eL --no-headers` 行数（或回退 `/proc/*/status` 的 `Threads:` 累加）采集。
6. **体积封顶**：输出前验证单行 JSON `≤ 64 KiB`（远低于 `SCRIPT_OUTPUT_LIMIT = 256 KiB`），超限时裁剪次要列表并标 `truncated: true`。

### 4.2 建连中止、同连接降级与单飞订阅隔离

1. **连接器层（`server-health.connector.ts`）**：
   - 函数签名 `probeServerHealth(target: SshTarget, request: { sections, topN }, signal: AbortSignal, timeoutMs = 15_000)`，纯连接器不 import 任何 Service。
   - 内部新建联合 `AbortController`（绑定外部 `signal` + `15_000ms` 定时器）：将建连 `connectSshClient(target)` 与取消信号竞速，一旦 `abort` 触发立即对建连句柄/已建连 `client` 执行 `client.destroy()`，杜绝建连挂死泄漏。
   - 若执行 `/usr/bin/python3` 返回 `exitCode === 127` 或明确缺失 Python 3，则在**同一个 `client`** 上检查 `!combinedSignal.aborted` 后调用 `readSshMetrics(client)` 返回降级原始结果（`pythonAvailable: false`），`finally` 统一关闭 `client`。
2. **服务层（`server-health.service.ts`）**：
   - 入口先执行 `const { connection, target } = await resolveSshTarget(connectionId, expectedRevision)`（验证存在、SSH 类型、`connection.updatedAt === expectedRevision`），随后计算 `targetFingerprint = deployTargetRevision(connection)` 与 `targetRevision = connection.updatedAt`。
   - 单飞键为 `${connectionId}|${targetFingerprint}|${sortedSections.join(',')}|${topN}`；单飞条目维护：
     - `subscribers: Map<string, { ownerId: string; signal?: AbortSignal; cleanup: () => void; reject: (err: Error) => void }>`
     - `upstream: AbortController`
   - 任一调用方传入独立 `signal` 或 IPC 触发 `cancelServerHealthByOwner(ownerId, connectionId?)` 时，仅移除对应订阅并使其 Promise 以取消错误结束；仅当 `subscribers.size === 0` 时才 `upstream.abort()` 释放底层 SSH 连接与全局 4 并发槽位。
   - `main/index.ts` 在 `win.on('closed')` 调用 `cancelServerHealthByOwner(String(ownerId))`，在 `before-quit` 调用 `cancelAllServerHealth()`。

### 4.3 分层清洗与 `ok` 真值表（`server-health.model.ts`）

- **`sanitizeIdentifier(value, maxLen)`**：移除 `[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]`、截断至 `maxLen`、经 `maskSensitive()` 脱敏（保留合法服务名/路径如 `oauth2-proxy.service`）。
- **`sanitizeFreeText(value, maxLen)`**：走 `sshEvidence(value, maxLen)`，返回 `{ text, suspicious, truncated }`，用于 OOM 日志、systemd 描述、展示文本、SMART/RAID 摘要与错误消息。
- **`ok` 真值表**：逐项判断 `requestedSections` 是否有至少 1 个维度产出了有效观测结论（`gpu` 的 `no_gpu` / `driver_missing` / `permission_denied` 计为有效结论，`error` 不计；Python 缺失降级仅对 `cpu`/`memory`/`disk`/`network` 有效）；有效结论数 `>= 1` 则 `ok = true`，为 `0` 则 `ok = false` 且不写入 30 分钟趋势环。

### 4.4 前端链式轮询、下钻与联动

- **链式 `setTimeout`**：`server-health.store.ts` 记录 `pollTimer` 与 `consecutiveFailures`；仅在当前 `refresh()` `finally` 结束、页面仍可见、仍在 `'server-health'` 视图且 `intervalMs > 0` 时调用 `setTimeout(tick, intervalMs)`。主动取消抛出的 `isAbortError` 直接忽略、**不递增 `consecutiveFailures`**；仅真实采集失败递增，达 3 次自动切换为暂停并给出明确提示。
- **卡片下钻**：点击总览卡片调用 `focusSection(section)`，切换分项筛选并 `scrollIntoView({ behavior: 'smooth', block: 'start' })`。
- **预填与高亮**：
  - `IconRail.tsx`：`const current = destination?.section === 'manual' || destination?.section === 'prefill' ? view : destination?.section ?? view`。
  - `ScheduledTaskDialog` / `AlertRuleDialog` 接收可选 `initialPrefill`，名称强制 `.slice(0, 40)`；若来源异常为 GPU/inode，弹窗顶部展示柔和提示条「一期告警规则仅支持 4 项基础主机指标（内存/磁盘容量/1 分钟负载/每核负载），GPU 与 inode 暂不支持告警阈值」。

## 5. 分阶段实施步骤

1. **阶段一（当前复审版）**：完成 `specs/118-server-health-monitoring/{spec.md, plan.md, tasks.md}` 全部必改项/建议项/Q1–Q7 收敛，交「灯塔」复审通过。
2. **阶段二（复审通过后，按 `docs/开发规范.md` §2.4 顺序编码）**：
   - T118-1 共享契约 → T118-2 Python 模板与连接器 → T118-3 纯模型与服务/单飞/内存环 → T118-4 Controller/Preload/生命周期回收 → T118-5 MCP 只读工具与 AI 联动 → T118-6 前端 Store 与原生 SVG 图表 → T118-7 BoardUI 面板与下钻 → T118-8 三大联动与 `IconRail` 预填高亮 → T118-9 Smoke 脚本、全量门禁与项目文档更新。
3. **阶段三（具备真机 Linux / GPU 环境后）**：执行 `tasks.md` 阶段三真机联调项，由「船检」输出 `specs/118-server-health-monitoring/test-report.md`。

## 6. 测试与验证方案

1. **静态与隔离构建门禁**：
   - `cd apps/desktop && npm run typecheck`
   - `npx electron-vite build --outDir "G:\agent运维工具\apps\desktop\node_modules\.cache\opswharf-118\build"`
   - `npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3`
2. **专项单测与契约测试**：
   - `server-health.py.test.ts`、`server-health.model.test.ts`、`server-health.service.test.ts`、`server-health-tool.test.ts`、`server-health.store.test.ts`
   - `registry.test.ts`（`125 → 127`，`serverHealth: 2`）、`tool-contract.test.ts`（前 125 项哈希零变化）、`deployment-governance.test.ts`（`WRITE_TOOLS=40`、`pages=20`、`capabilities=98`）、`cross-module.test.ts`
3. **隔离桌面走查**：`smoke-server-health.cjs` + `smoke-navigation.cjs`（同步 Mock `serverHealth:*`）。

## 7. 风险与回退方案

- **风险缓解**：详见 `spec.md` §8 与 §4.1–§4.4（12s 模板预算、僵死挂载排除、物理盘白名单、链式轮询防堆叠、单飞订阅隔离、窗口/退出回收、零写工具与零直接写按钮）。
- **代码级回退**：撤回 `navigation.ts`/`IconRail.tsx`/`App.tsx` 的 `'server-health'` 与 `'prefill'` 改动、撤回 `main/index.ts` 控制器注册与清理钩子、撤回 `serverHealth` MCP 工厂注册及新增文件，即可 100% 恢复至基线 `2ee0572`，对既有 125 工具、40 写工具、SSH/巡检/告警/117 大模型部署零影响。
