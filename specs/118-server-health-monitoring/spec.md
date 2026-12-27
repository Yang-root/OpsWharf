# 118 服务器状态监测面板与 Agent 只读采集工具（118-server-health-monitoring）

> 状态：阶段一规格复审版（已按「灯塔」首轮评审意见完成全部 6 项必改项、5 项建议项及 Q1–Q7 拍板口径收敛，零残留待决项）  
> 基线：`Yang-root/118-server-health-monitoring` @ `2ee0572`（基于 117 合并后的 `develop`）  
> 关联规格：[010 SSH 隧道与主机监控](../010-sftp-tunnel-monitor/spec.md)、[083 八组导航](../083-navigation/spec.md)、[084 新版前端](../084-ui-redesign/spec.md)、[085 主机指标与采样](../085-host-metrics/spec.md)、[109 超级 SSH 智能体](../109-super-ssh-agent-core/spec.md)、[114 治理与可观测性](../114-deployment-governance/spec.md)、[116 自适应输出与受控执行](../116-ai-adaptive-response/spec.md)、[117 SSH Agent 部署大模型](../117-ssh-llm-deploy/spec.md)  
> 规划依据：主仓库 `G:/agent运维工具/docs/261224新功能开发计划.md`（未入库规划草案 §3 P0.1、§6.6、§6.7）及仓库内 `docs/开发规范.md`、`docs/UI设计规范-BoardUI风格.md`、`docs/架构调整方案.md`

## 1. 背景与目标

OpsWharf 现已具备 SSH 终端内嵌轻量主机监控条（`SshMonitor`，仅负载/内存/根磁盘/总流量 4 项）、基础指标只读工具 `ops_ssh_metrics` 与单机排障工具 `ops_host_overview` / `ops_process_list`。但在日常巡检、GPU 推理宿主机观测与性能瓶颈定位中仍存在三类缺口：

1. **缺乏统一可视化服务器状态监测视图**：用户不打开 SSH 终端会话就无法查看单机实时健康状态、单核 CPU、多卡 GPU（显存/利用率/温度/功耗/ECC/占用进程）、Swap/OOM、多挂载点容量与 inode、磁盘 I/O 与 SMART/RAID/LVM、网络速率/监听端口/TCP 重传、线程数/文件句柄与失败 systemd 单元。
2. **面板与 Agent 证据口径未打通**：终端监控条与 Agent 工具各自采样，缺少同一套主进程只读采集服务，导致面板展示数值与 Agent 分析证据难以一一对应，且无法复用面板刚采集的近 30 分钟短期趋势。
3. **观测到处置缺少受控联动**：监测发现异常后，用户需要手工切页复制主机名与异常数据才能发起 Agent 分析、创建定时巡检或配置告警阈值。

核心目标：

1. **双入口同源只读采集**：在主进程建立统一只读采集服务（`server-health.service.ts`），同时供「服务器监测」面板（IPC）与 Agent 新增只读 MCP 工具共用，确保面板数值与 Agent 证据完全一致，且全程只读免写审批；后续 `136-agent-host-profile` 亦可复用该采集后端（本期不提前实现 136）。
2. **完整 6 类主机与 GPU 可观测维度**：支持按需组合采集 CPU/系统、GPU、内存/Swap、磁盘/存储、网络、进程/资源 6 类数据；无 GPU、无驱动、缺工具或非 root 权限受限时如实说明原因，绝不编造数据；支持 Agent 在已授权多主机范围内逐一查询并表格汇总。
3. **贴合 083/084 架构收敛的唯一新增界面**：归入现有「监控与事件」导航组二级视图（不新增一级导航、不新增独立设置页/时序库），一期面板聚焦单机状态监测与短期趋势，严格遵循 BoardUI 风格与原生 SVG 趋势图，面板本身零直接写按钮，通过「让 Agent 分析」「创建定时巡检」「设置告警阈值」安全回填上下文并复用既有对话/任务卡/巡检/告警/审批链路。
4. **严格守住既有契约红线**：不新增任何写工具（114 `WRITE_TOOLS` 保持 40 不变）；前 125 个 MCP 工具名称、顺序、描述、参数模式哈希零变化；`modules/gateway.ts`（20 页/98 能力）零改动；渲染层不直连数据库/SSH、零凭据暴露。

## 2. 范围

### 做

- **主进程统一只读采集链路**：新增固定 Linux Python 3 只读探测模板（`server-health.py`）、纯连接器（`server-health.connector.ts`）、纯模型计算/校验/分层清洗（`server-health.model.ts`）、统一采集与 30 分钟内存环形缓冲服务（`server-health.service.ts`）及只读 IPC 控制器（`server-health.controller.ts`）。
- **6 类按需采集维度**：覆盖 CPU/系统、GPU（含多卡与缺失/无驱动原因与受控建议）、内存/Swap（含 OOM）、磁盘/存储（含挂载点、inode、I/O 速率/延迟与 SMART/RAID/LVM 摘要）、网络（含网卡速率/流量、连接数、监听端口、TCP 重传/丢包/错误、零公网外联的基础 DNS 配置与本机解析检查）、进程/资源（含 CPU/内存 Top 进程、僵尸进程、线程数、FD、失败 systemd 单元）。
- **唯一新增界面「服务器监测」面板**：挂载至现有「监控与事件」导航组二级视图（`AppView = 'server-health'`），提供顶部工具栏（SSH 主机选择、手动刷新、自动刷新 `5s / 10s / 30s / 关闭`（默认关闭）、最近更新时间与采集状态、零凭据展示）、可点击下钻的总览卡片（磁盘卡同时体现最高容量与最高 inode）、近 30 分钟本地内存原生 SVG 趋势图、6 类分项详情，以及三大只读/回填联动入口（让 Agent 分析 / 创建定时巡检 / 设置告警阈值）。
- **Agent 新增只读 MCP 工具**：在 `EXPECTED_TOOL_ORDER` 第 125 项之后追加 2 个只读工具 `ops_server_health`、`ops_server_health_trend`（`serverHealth` 领域工厂，总工具数 `125 → 127`），纳入 `repeatable` 清单、审计脱敏、`failedProbe` 与 `cross-module.ts` 独立只读监测提示段。
- **单飞订阅隔离与生命周期回收**：先校验目标修订再按完整连接指纹入单飞池、引用计数多订阅者独立取消、建连与执行共用 15s `AbortController`、窗口关闭与应用退出自动回收在途采集、链式 `setTimeout` 轮询与页面不可见自动暂停。

### 不做

- 不新增一级导航组、不新增独立设置页或偏好项、不新增除「服务器监测」面板外的任何新页面/模块；不做多机大屏监控平台或 CMDB 页面（一期面板聚焦单机监测，多主机汇总通过 Agent 在授权范围内逐一调用 `ops_server_health` 完成）。
- 不新增独立时序数据库（如 SQLite 时序表、Prometheus、InfluxDB 等），不将 30 分钟高频采样落盘；仅保留当前会话主进程内存短期环形缓冲。
- 不在监测面板上提供任何直接写/变更按钮（如杀进程、重启服务、清缓存、装驱动、修改 sysctl 等）；所有变更只能经 Agent 对话/既有专业页走受控审批流。
- 不自动安装、升级或卸载显卡驱动（NVIDIA Driver / CUDA）、`smartmontools`、`lvm2` 或其他系统包；缺少驱动或工具时仅如实报告原因并可选给出受控只读建议。
- 不重复建设关键服务/端口可达性探测模块：关键服务与指定端口可达性检查继续复用既有只读工具（`ops_service_status`、`ops_systemd_status`、`ops_network_probe`、`ops_docker_ps`）与既有巡检模板。
- 不新增任何 MCP 写工具（114 `WRITE_TOOLS` 严格保持 40 不变）；不修改前 125 个 MCP 工具的名称、顺序、描述或 `inputSchema`（含 `ops_ssh_metrics`、`ops_module_*`，保证 `tool-contract.test.ts` 前 125 项哈希零变化）；不修改 `modules/gateway.ts`（保持 20 页 / 98 能力）。
- 不向任何公网域名发起 DNS/HTTP 外联探测（零公网外联）。
- 不改造既有告警引擎或扩展 `AlertMetric` / `inspection-templates.ts`（一期联动复用现有 `ssh-host-metrics` 模板与 4 项基础 SSH 告警指标，UI 诚实明示 GPU 与 inode 暂不支持告警阈值）。
- 不支持 Windows/macOS 目标主机的专用探针（本期目标主机沿用 106/109/117 范围，限定 Linux/POSIX SSH 主机）；不向 Copilot 开放工具。
- 本阶段（阶段一）不编写业务代码、不创建 `test-report.md`（留给「船检」）、不执行 `git add` / `git commit` / `git push` / 打包发布。

## 3. 用户故事

1. **实时观测与多卡 GPU 巡查**：运维人员在「监控与事件 → 服务器监测」中选择一台已配置的 SSH 主机（自动采集 1 次快照，自动刷新默认关闭），立即查看 CPU 总/单核负载、多张 NVIDIA GPU 的利用率/显存/温度/功耗/ECC 与占用进程、内存/OOM、挂载点容量与 inode/IO、网络流量与重传、Top 进程/线程数/FD 与失败 systemd 单元；点击任意总览卡片即可下钻定位到对应分项详情；无 GPU 的普通机器清晰展示「未检测到独立 GPU」，不出现伪造 0 值。
2. **短期趋势定位抖动**：运维人员按需手动将自动刷新切换至 `5s` / `10s` / `30s`，观察近 30 分钟原生 SVG 趋势图中的 CPU/内存/磁盘/网络/GPU 波动；切换到其他页面、最小化窗口或切换主机时自动暂停并取消本窗口旧主机在途采集，不拖慢远端主机，也不误中断同时运行中的 Agent 采集。
3. **面板与 Agent 同源排查及多主机汇总**：发现某主机内存逼近阈值、inode 打满或 GPU 显存异常时，点击「让 Agent 分析」，侧边 AI 抽屉自动切换至 Agent 模式、以 `connection.updatedAt` 锁定该主机修订并预填脱敏异常摘要（不自动发送）；用户确认发送后，Agent 调用 `ops_server_health` / `ops_server_health_trend` 获取与面板完全一致的同源数据继续排查，也可在多主机授权范围内逐一查询并输出对比表格。
4. **一键衔接定时巡检与告警**：运维人员在面板点击「创建定时巡检」或「设置告警阈值」，直接跳转至现有「定时任务」或「告警与通知」页面（侧栏高亮保持在目标视图）并打开预填当前 SSH 主机、模板与规范化名称（≤40 字符）的弹窗；若异常为 GPU/inode，明确提示一期告警阈值仅支持 4 项基础主机指标，用户审核后保存。

## 4. 双入口同源采集与 6 类采集范围

### 4.1 同源采集原则与降级口径

- **单一主进程服务**：`server-health.service.ts` 对外提供 `collectServerHealth()`、`getServerHealthHistory()`、`cancelServerHealthByOwner()` 与 `cancelAllServerHealth()`；桌面端 IPC 与 Agent MCP 工具共用同一套采集模板、参数校验、指标公式、状态判定、分层清洗与 30 分钟内存趋势环。
- **与 085 基础指标同口径**：`loadPerCpu`、`memoryPercent`、`diskPercent` 严格复用 `apps/desktop/src/shared/host-metrics.ts` 的 `hostIndicators` / `hostPercent` / `nonnegative` / `coreCount`，确保与 `ops_ssh_metrics`、巡检报告和告警阈值完全同口径。
- **单次采集即得速率**：固定 Python 模板在需要速率的维度（`cpu` / `disk` / `network`）内对 `/proc/stat`、`/proc/diskstats`、`/proc/net/dev` 执行固定 `300ms` 间隔双采样求差，确保面板首次打开与 Agent 单次调用均可立即获得准确的 CPU 总/单核使用率、磁盘读写速率/延迟与网卡上下行速率。
- **Python 3 缺失同连接受控降级（已拍板 Q6）**：主采集路径通过 `/usr/bin/python3 -I -c <program>` 执行固定只读模板；当目标机缺少 `/usr/bin/python3`（退出码 `127` 或明确报 `python3` 不存在）时，在 `server-health.connector.ts` 内复用**当前已建立的同一个 `ssh2.Client`**（不重建第二次 SSH 连接，共用同一 15s `AbortController`）降级调用既有只读 `readSshMetrics(client)`，回填 `cpu`（负载/核数/uptime）、`memory`（总量/已用/可用/占比）、`disk`（根挂载容量）、`network`（累计总流量）四类基础字段，标记 `pythonAvailable: false, degraded: true` 并将全部未覆盖的维度与子项写入 `missing[]`；若请求维度全为降级无法覆盖的维度（如仅请求 `['gpu']` 或 `['process']`），则 `ok = false`（详见 §6.3 真值表）。
- **关键服务/端口可达性边界**：面板一期聚焦单机 6 类状态监测；针对特定 systemd 单元、容器或回环端口/TLS 证书的专项可达性探测继续复用既有只读工具 `ops_service_status`、`ops_systemd_status`、`ops_network_probe`、`ops_docker_ps` 及巡检模板，不重复实现。

### 4.2 6 类采集明细与缺失/防护口径

所有采集动作均为**固定只读命令或 `/proc`、`/sys` 文件读取**，禁止执行任意用户输入，禁止隐式 `sudo` 提权；Python 模板内置 **12s 总截止时钟**（`DEADLINE = time.monotonic() + 12.0`），每次外部子命令超时取 `min(cmd_timeout, remaining_budget)`，余量不足（`< 0.5s`）时跳过增强项并写入 `missing[]`（`code: 'timeout'`）：

| 类别 (`section`) | 采集字段 | 远端只读来源（无 shell 拼接） | 缺失 / 安全防护口径 |
|---|---|---|---|
| `cpu`（CPU / 系统） | CPU 型号、物理/逻辑核数、架构、整体使用率（含 user/sys/iowait/idle）、单核使用率数组（上限 128 核 + `perCoreTruncated`）、load 1/5/15m 与每核负载、uptime、OS 名称/版本、内核版本、主机名、时间同步状态（是否同步/来源/偏移 ms/服务端时间）、CPU Top 进程摘要（≤10） | `/proc/cpuinfo`、`/proc/stat`（300ms 差分）、`/proc/loadavg`、`/proc/uptime`、`/etc/os-release`、`os.uname()`、`timedatectl show` / `chronyc tracking`、`ps` | 时间同步工具缺失或预算不足时 `timeSync.synced = null` 并写入 `missing[]`；多于 128 核截断并标 `perCoreTruncated: true` |
| `gpu`（GPU） | 状态枚举 `available \| no_gpu \| driver_missing \| permission_denied \| error`、原因说明、驱动版本、CUDA 版本、卡数；每卡（多卡上限 16）：索引、型号、GPU 利用率%、显存控制器利用率%、显存已用/总量 MiB 及占比、温度 ℃、功耗/上限 W、风扇%、PState、ECC 模式与易失/累计可纠/不可纠错误数、单卡告警标签；GPU 计算占用进程（`gpuIndex/pid/processName/usedMemoryMiB`，上限 32）；无驱动/受限时附受控只读建议列表 | `/sys/bus/pci/devices/*/vendor`（区分 `0x10de` NVIDIA 等 PCI 硬件存在性）+ `nvidia-smi --query-gpu=...` + `nvidia-smi --query-compute-apps=...` | 无独立 GPU 返回 `no_gpu`；检测到 NVIDIA PCI 但 `nvidia-smi` 不存在/驱动未加载返回 `driver_missing` 并附受控安装建议（不自动安装）；权限不足返回 `permission_denied`；调用失败/超时返回 `error`；数值缺失一律 `null` |
| `memory`（内存 / Swap） | 内存总量/已用/可用/空闲/缓存/缓冲字节数与使用率%；Swap 总量/已用/空闲与使用率%；`oomKillCount`；近期 OOM 事件摘要（上限 10 条，经 `sshEvidence` 脱敏且标 `untrusted`） | `/proc/meminfo`、`/proc/vmstat`（`oom_kill`）、`journalctl -k` 或 `dmesg -T` 固定过滤 `Out of memory\|Killed process` | 非 root 且 `dmesg_restrict=1` 无权限读取内核日志或预算不足时，`oomLogUnavailableReason` 如实标注原因，不把空列表当成「零 OOM」 |
| `disk`（磁盘 / 存储） | 真实本地挂载点列表（上限 32）：设备、挂载点、文件系统、容量已用/可用/总量/占比%、inode 已用/总量/占比%、读写状态 `rw \| ro \| unknown`；磁盘 I/O（上限 16 物理块设备）：读写 B/s、读写 IOPS、平均 IO 延迟 `avgAwaitMs`、IO 利用率%；存储健康摘要：SMART 健康/温度/磨损、软 RAID 阵列状态、LVM 卷组容量 | `os.statvfs` + `/proc/mounts`、`/proc/diskstats`（300ms 差分）、`/proc/mdstat`、`smartctl -H -A`（若可用）、`vgs --noheadings --units b --nosuffix`（若可用） | **僵死挂载防护**：`/proc/mounts` 严格排除 `nfs*`/`cifs`/`smb*`/`fuse*`/`autofs` 及所有伪文件系统（`tmpfs`/`devtmpfs`/`proc`/`sysfs`/`overlay`/`squashfs`/`cgroup*` 等）再调 `statvfs`；**SMART 白名单**：仅扫 `/sys/block/` 下匹配 `^(?:sd[a-z]+\|nvme\d+n\d+\|vd[a-z]+\|hd[a-z]+\|xvd[a-z]+)$` 的物理块设备，最多 **8** 盘；`smartctl`/`vgs` 缺失、无权限或预算不足写入 `missing[]`；发现 `ro` 只读挂载立即记入异常 |
| `network`（网络） | 网卡列表（上限 32，汇总速率排除 `lo`）：名称、状态 `up/down/unknown`、链路速率 Mbps、IPv4 列表、实时 rx/tx B/s、累计收发字节与错误/丢包数；连接状态汇总（ESTABLISHED / TIME_WAIT / CLOSE_WAIT / LISTEN / SYN_RECV / total）；监听端口表（上限 50，协议/绑定地址/端口/进程短名）；TCP 异常统计（重传段数、入包错误、RST 数、重传占比）；**零公网外联**基础 DNS 检查（`/etc/resolv.conf` 解析器列表与数量 + 本机 `hostname`/`localhost` 本地解析结果与耗时 ms） | `/proc/net/dev`（300ms 差分）、`/sys/class/net/<if>/{operstate,speed}`、`ip -4 -o addr`、`ss -s`、`ss -lntup`（或 `-lntu`）、`/proc/net/snmp`、`/etc/resolv.conf` + 本机 `socket.getaddrinfo`（仅 `hostname`/`localhost`，≤1s 超时） | **零公网外联**：严禁向任何公网域名或外部 URL 发起解析或连接；非 root 看不到监听进程名时返回 `processName: null` |
| `process`（进程 / 资源） | 总进程数、运行中/休眠/僵尸进程数、**总线程数（`threadCount`）**、僵尸进程列表（上限 10）；CPU Top N 与内存 Top N 进程表（N ∈ [1, 20]，默认 10，字段：`pid/ppid/user/state/cpuPercent/memPercent/rssBytes/comm`）；文件句柄 FD 已分配/系统上限/占比%；失败 systemd 单元数与摘要（上限 20，单元名/状态/脱敏描述） | `/proc/sys/fs/file-nr`、`/proc/sys/fs/file-max`、`ps -eo pid,ppid,user,stat,pcpu,pmem,rss,comm`、`ps -eL --no-headers`（或 `/proc/*/status` 统计线程数）、`systemctl --failed --no-pager --plain --no-legend` | **严禁采集完整进程命令行参数 `args`/`cmdline`**（防 CLI 参数中的密码/Token 泄露）；非 systemd 主机标 `failedUnits.available = false` 并说明原因 |

## 5. 界面与交互（唯一新增界面）

严格遵循 `docs/UI设计规范-BoardUI风格.md`：暖白画布 `#f2f0ec` / 深色暖暗灰 `#111110`、纯白/深色 20px 大圆角浮层卡片（`.card`）、柔和暖阴影、低饱和状态标签（`.chip-success / .chip-warn / .chip-danger / .chip-info`）、React Aria 交互组件（`Select`、`SegmentedControl`、`Tooltip`）、原生 SVG 趋势图表（禁止引入 ECharts / Chart.js / Recharts 等第三方图表库）。

### 5.1 导航位置与路由挂载

- **导航归属**：归入现有「监控与事件」导航组二级视图（`apps/desktop/src/renderer/src/components/layout/navigation.ts`），**不新增一级导航组**，贴合 083/084 架构收敛。
  - `AppView` 新增 `'server-health'`，标题「服务器监测」，副提示「CPU / GPU / 内存 / 磁盘 / 网络 / 进程」，挂载于 `监控与事件` 组内。
  - `TitleBar` 与 `CommandPalette`（`Ctrl+K`）自动复用 `navigation` 声明，可快速直达。
  - `IconRail.tsx` 同步将 `destination?.section === 'prefill'` 归入按 `view` 高亮（与 `'manual'` 一致），确保从监测面板跳转至「定时任务」「告警与通知」预填弹窗时侧栏高亮正确落在该视图。

### 5.2 顶部工具栏

采用 `.card`（20px 圆角）承载，支持窄屏自动折行（`flex-wrap`），**严禁显示任何密码、私钥、口令或连接串凭据**：

1. **已授权主机选择**：使用现有 React Aria `<Select>` 列出已配置 SSH 连接，每项展示连接名、环境色胶囊（生产/测试/本地）与 `host:port`（零凭据）；选中主机后**自动采集 1 次快照**。无 SSH 连接时展示空态引导按钮「前往工作台新建连接」。
2. **手动刷新按钮**：触发一次完整 6 类即时采集；采集中显示加载态并防重复点击；支持取消当前慢请求。
3. **自动刷新间隔**：使用现有 React Aria `<SegmentedControl>` 提供 `5s` / `10s` / `30s` / `关闭` 四档，**默认设为「关闭」**（避免打开页面即持续轮询生产主机）。
4. **最近更新时间与采集状态**：`tabular-nums` 等宽显示最近采样时间、耗时 ms，以及状态胶囊（正常 / 部分降级 / 存在异常 / 采集中 / 轮询已暂停 / 采集失败）；存在缺失项时通过 React Aria `<Tooltip>` 显示缺口摘要。
5. **三大联动操作按钮（零直接写按钮）**：
   - **「让 Agent 分析」**：重新拉取 `connections:list` 核对 `conn.updatedAt === snapshot.targetRevision` 后，调用 `useAiStore.getState().handoff({ targets: [{ id: conn.id, updatedAt: conn.updatedAt }] }, draft)` 预填当前主机与脱敏异常/关键指标摘要至 Agent 输入框并展开 AI 抽屉（切换为 Agent 模式，**不自动发送**）；若已有未发送 Agent 草稿或任务运行中，给出非破坏性提示不覆盖用户草稿。
   - **「创建定时巡检」**：跳转至现有「定时任务」视图（`ScheduledView`）并自动打开新建弹窗（`ScheduledTaskDialog`），预填 `templateId = 'ssh-host-metrics'`、当前 SSH 连接 ID 与截断至 40 字符的建议任务名（`${conn.name} 主机健康巡检`.slice(0, 40)），由用户确认频率并保存。
   - **「设置告警阈值」**：跳转至现有「告警与通知」视图（`AlertsView`）并自动打开新建规则弹窗（`AlertRuleDialog`），预填 `templateId = 'ssh-host-metrics'`、当前 SSH 连接 ID、按当前异常推断的 4 项基础 SSH 指标（`memoryPercent` / `diskPercent` / `load1` / `loadPerCpu`）与截断至 40 字符的规则名（`.slice(0, 40)`）。**若当前异常涉及 GPU 或 inode，弹窗/提示条明确说明「一期告警规则仅支持 4 项基础主机指标（内存/磁盘容量/1 分钟负载/每核负载），GPU 与 inode 暂不支持告警阈值」**。

### 5.3 页面布局与交互细节

1. **异常摘要条（有异常或降级时显示）**：置顶柔和警示条，列出确定性异常（如根分区只读挂载、内存 >90%、磁盘或 inode >85%、OOM 新增、GPU 温度过高/不可纠 ECC、存在失败 systemd 单元、采集部分降级），附带「让 Agent 分析」快捷入口。
2. **总览卡片区（全部支持点击下钻）**：自适应栅格（宽屏 4–5 列，中等宽度 2 列，窄屏 1 列），每个 20px `.card` 支持键盘聚焦与点击下钻（切换分项筛选并平滑滚动定位到对应分项详情卡片）：
   - **CPU & 负载**：总使用率 % + 1/5/15m 负载 + 内嵌原生 SVG Sparkline；
   - **GPU 状态**：有卡时展示卡数、最高利用率 %、总显存占比、最高温度 ℃ 与 Sparkline；无卡/无驱动/受限时以低饱和中性样式如实说明状态与原因（不显示 0% 假曲线）；
   - **内存 & Swap**：内存占用 % + 已用/总量 + Swap 提示 + OOM 计数徽标 + Sparkline；
   - **磁盘 & inode**：**同时体现最高挂载点容量占用 % 与最高 inode 占用 %** + 当前读写吞吐 + RO/SMART 异常标记 + Sparkline；
   - **网络**：实时总下行/上行速率 + ESTABLISHED 连接数 + TCP 重传提示 + Sparkline。
3. **近 30 分钟短期趋势卡片**：原生 SVG 多序列折线图（复用 `TrendChart.tsx` 同系轻量 SVG 规范，零第三方图表库），支持 React Aria `<SegmentedControl>` 切换维度（`CPU & 负载` / `内存 & 磁盘` / `网络速率` / `GPU`）与窗口（`5m` / `15m` / `30m`），使用 CSS token 变量自适应浅/深主题；采样点 `< 2` 时展示真实空态提示「继续刷新即可生成趋势曲线」。
4. **6 类分项详情区**：提供维度筛选分段控件（全部 / CPU / GPU / 内存 / 磁盘 / 网络 / 进程），每个分项以 20px `.card` 清晰排布：
   - **CPU / 系统**：基础元信息网格 + 使用率拆分进度条 + 单核使用率热力格（超过 16 核支持展开/收起）+ Top CPU 进程简表；
   - **GPU**：驱动/CUDA 元信息条 + 多卡详情子卡（利用率、显存进度条、温度/功耗/风扇、ECC 错误状态）+ GPU 进程表；无 GPU 或缺驱动时展示真实原因卡片与只读受控建议（明确提示「如需安装驱动或修复请通过 Agent 走受控审批或人工处理」）；
   - **内存 / Swap**：内存组成条（已用/缓存/缓冲/可用）+ Swap 进度条 + OOM 计数与近期脱敏 OOM 记录折叠区；
   - **磁盘 / 存储**：挂载点容量与 inode 表格（含 `rw`/`ro` 胶囊，`overflow-x-auto`）+ 磁盘 I/O 速率/延迟表 + SMART/RAID/LVM 三联健康摘要卡；
   - **网络**：网卡速率/流量/错包表 + 连接状态分布胶囊 + 监听端口表 + TCP 重传统计与零公网外联 DNS 本地检查结果；
   - **进程 / 资源**：CPU Top / 内存 Top 分段切换表 + 进程总数/运行/休眠/**总线程数**/僵尸进程摘要与列表 + FD 句柄占用进度条 + 失败 systemd 单元表。

### 5.4 轮询节流、链式调度与边界状态

- **链式 `setTimeout` 调度（禁止 `setInterval`）**：开启自动刷新（`5s` / `10s` / `30s`）时，仅在前一次采集完成后（`finally` 阶段）才启动下一次 `setTimeout`，彻底杜绝慢 SSH 响应导致的定时请求堆叠。
- **自动暂停规则**：发生以下任一条件时，渲染层立即清除定时器并向主进程发送 `serverHealth:cancel` 仅取消本窗口订阅：
  1. 用户切换目标主机；
  2. 离开「服务器监测」视图（组件卸载或 `view !== 'server-health'`）；
  3. 窗口隐藏或最小化（`document.visibilityState !== 'visible'`）；恢复可见时若自动刷新开启则重新触发链式轮询；
  4. 连续真实采集失败达到上限（默认 3 次）自动降级为「已暂停（连续失败）」，提示用户排查连接后手动刷新；**主动取消（切主机/离页/隐藏/手动取消引发的 AbortError）绝不计入连续失败次数**。
- **并发与超时**：主进程单飞按 `(connectionId, targetFingerprint, sections, topN)` 订阅复用；全局同时活跃 SSH 采集上限为 4；建连与执行共用 15s 硬超时 `AbortController`。
- **窄屏与明暗主题**：在最小窗口宽度 `1100px` 且 AI 抽屉展开（主列约 `560–640px`）下，顶部工具栏折行不裁切、总览卡回落 2 列、表格横向可滚不撑爆布局；浅色与深色模式全部依赖 `--app-*` Token。

## 6. 接口契约（共享类型 / IPC / MCP 工具）

### 6.1 共享类型契约

新增 `apps/desktop/src/shared/contracts/server-health.ts`，并在 `apps/desktop/src/shared/api.ts` 追加 `export type * from './contracts/server-health'`（不改动任何现有导出类型）：

- `ServerHealthSection = 'cpu' | 'gpu' | 'memory' | 'disk' | 'network' | 'process'`
- `ServerHealthLevel = 'healthy' | 'warning' | 'critical' | 'degraded' | 'unavailable'`
- `ServerHealthGpuStatus = 'available' | 'no_gpu' | 'driver_missing' | 'permission_denied' | 'error'`
- `ServerHealthMissingItem = { section: ServerHealthSection; item: string; code: 'missing_tool' | 'permission_denied' | 'unsupported' | 'timeout' | 'error'; reason: string }`
- `ServerHealthAnomaly = { id: string; section: ServerHealthSection; severity: 'warning' | 'critical'; title: string; detail: string; metricHint?: 'memoryPercent' | 'diskPercent' | 'load1' | 'loadPerCpu'; alertUnsupportedHint?: string }`
- `ServerHealthCpu`、`ServerHealthGpu`、`ServerHealthMemory`、`ServerHealthDisk`（含 `maxUsedPercent` 与 `maxInodeUsedPercent`）、`ServerHealthNetwork`、`ServerHealthProcess`（含 `threadCount: number | null`）
- `ServerHealthSnapshot`：
  - **`targetRevision: string`**：**统一使用 `connection.updatedAt`**（与 `ConnectionSummary.updatedAt`、Agent `scopeRevision` 及 handoff 校验完全一致；完整连接指纹 `deployTargetRevision(connection)` 仅作为主进程内部缓存/单飞键，不对外混用）。
  - 含 `connectionId`、`connectionName`、`env`、`targetRevision`、`collectedAt`、`durationMs`、`ok`、`degraded`、`pythonAvailable`、`overallStatus`、`requestedSections`、`missing`、`anomalies`、`evidenceRef`（`health:<uuid>`）、`untrusted: true`、`suspicious`、`summary`、`cpu?`、`gpu?`、`memory?`、`disk?`、`network?`、`process?`。
- `ServerHealthTrendPoint`（30 分钟内存趋势单点：`at`、`cpuUsagePercent`、`load1`、`memoryUsedPercent`、`diskMaxUsedPercent`、`diskMaxInodePercent`、`diskReadBps`、`diskWriteBps`、`netRxBps`、`netTxBps`、`gpuMaxUtilPercent`、`gpuVramUsedPercent`、`gpuMaxTempC`，均 `number | null`）
- `ServerHealthSnapshotInput`、`ServerHealthHistoryInput`、`ServerHealthHistoryResult`（`targetRevision` 同样为 `connection.updatedAt`）、`ServerHealthCancelInput`、`ServerHealthApi`

### 6.2 IPC 与 Preload 契约

在 `apps/desktop/src/shared/contracts/desktop.ts`（`DesktopApi`）与 `apps/desktop/src/preload/index.ts` 白名单暴露 `window.api.serverHealth`（注：本仓库渲染层类型由 `apps/desktop/src/renderer/src/env.d.ts` 引用 `DesktopApi` 统一提供，无独立 `preload/index.d.ts`），主进程由 `apps/desktop/src/main/controllers/server-health.controller.ts` 注册并受 `guardIpc` 来源帧保护：

| IPC 通道 | Preload 方法 | 入参 | 主进程透传上下文 | 返回值 | 校验与错误处理 |
|---|---|---|---|---|---|
| `serverHealth:snapshot` | `window.api.serverHealth.snapshot(input)` | `{ connectionId: string; sections?: ServerHealthSection[]; topN?: number; expectedRevision?: string }` | `ownerId = event.sender.id` | `Promise<ServerHealthSnapshot>` | 强校验 `connectionId` 非空且为 `ssh`、`sections` 白名单、`topN ∈ [1, 20]`、`expectedRevision` 与 `connection.updatedAt` 一致；错误统一收口为友好中文消息，零堆栈与凭据 |
| `serverHealth:history` | `window.api.serverHealth.history(input)` | `{ connectionId: string; minutes?: 5 \| 15 \| 30 }` | `ownerId = event.sender.id` | `Promise<ServerHealthHistoryResult>` | 校验 `connectionId` 与 `minutes`；读取前查 `readConnections()` 校验存在性与内部 `targetFingerprint`，不一致时自动清空并返回空历史；零 SSH 开销 |
| `serverHealth:cancel` | `window.api.serverHealth.cancel(input)` | `{ connectionId: string }` | `ownerId = event.sender.id` | `Promise<void>` | 校验 `connectionId`；**仅取消该 `ownerId` 对应的订阅者**，若仍有其他窗口或 Agent 订阅同一在途任务则底层采集继续运行 |

> 主机列表直接复用现有 `window.api.connections.list()`（`connections:list`），过滤 `type === 'ssh'`，零重复通道、零凭据回传。

### 6.3 Agent 新增只读 MCP 工具契约

在 `apps/desktop/src/main/ai/mcp/registry.ts` 追加领域工厂 `{ domain: 'serverHealth', create: createServerHealthTools }`，在 `EXPECTED_TOOL_ORDER` 末尾（第 125 项 `ops_llm_register_provider` 之后）严格追加 **2 个只读工具**，总工具数 `125 → 127`：

| # | 工具名 | 读写标记 | 需审批 | 114 `WRITE_TOOLS` | `repeatable` | `evidenceRef` 格式 | 职责 |
|---|---|---|---|---|---|---|---|
| 126 | `ops_server_health` | 只读（无 `write`） | 否 | 不加入（保持 40） | **是** | `health:<uuid>` | 对已授权 SSH 主机执行按需组合的 6 类实时只读监测（与面板 100% 同源），返回结构化快照、异常摘要、缺失原因与 `evidenceRef` |
| 127 | `ops_server_health_trend` | 只读（无 `write`） | 否 | 不加入（保持 40） | **是** | `health_trend:<uuid>` | 只读查询已授权 SSH 主机在当前会话主进程内存中保留的近 5/15/30 分钟短期采样趋势汇总、一行 `summary` 与抽稀采样点，零额外 SSH 连接 |

> `evidenceRef` 前缀 `health:` 与 `health_trend:` 均严格匹配 `context.ts:209` 的 `/^\w+:[a-f0-9-]{36}$/`，审计记录自动写入 `evidenceRef`。

**工具详细契约（均启用 `additionalProperties: false`，禁止模型传入 `revision`、主机地址、凭据或任意命令）**：

1. **`ops_server_health`**
   - `inputSchema`：
     - `connectionId`（string，必填，复用 `CONNECTION_ID`）
     - `sections`（可选 string 数组，枚举 `['cpu', 'gpu', 'memory', 'disk', 'network', 'process']`，`minItems: 1, maxItems: 6, uniqueItems: true`；缺省采全部 6 类）
     - `topN`（可选 integer，`minimum: 1, maximum: 20`，默认 `10`）
   - 权限与信号校验：入口先经 `assertInScope(options.scope(), connectionId)`、`options.scopeRevision?.(connectionId)`（缺失直接拒绝，作为 `expectedRevision` 核对 `connection.updatedAt`）与 `signal && !signal.aborted`。
   - 返回：`ServerHealthSnapshot`（含 `ok`、`degraded`、`pythonAvailable`、`targetRevision`、`evidenceRef: 'health:<uuid>'`、`untrusted: true`、`suspicious`、`missing`、`anomalies`、`summary` 及请求维度数据）。
   - **`ok` 真值表（严格对齐 `acp-outcome.ts:67` 与 `context.ts` `failedProbe`）**：

     | 场景 | `ok` | `degraded` | 写入 30m 趋势环 | `acp-outcome.ts` / 审计判定 |
     |---|---|---|---|---|
     | 全部请求维度正常采集完成 | `true` | `false` | 是 | 成功（`status: 'ok'`） |
     | 至少 1 个请求维度取得真实观测结论（含 `gpu.status` 明确为 `no_gpu` / `driver_missing` / `permission_denied`），其余维度部分缺失/超时/受限 | `true` | `true` | 是（缺失指标记 `null`） | 成功（`status: 'ok'`），回复须如实说明 `missing[]` |
     | Python 3 缺失且同连接降级 `readSshMetrics` 成功，且请求维度包含 `cpu`/`memory`/`disk`/`network` 之一 | `true` | `true` | 是（仅填基础标量） | 成功（`status: 'ok'`），明确标注降级原因 |
     | **全部**请求维度因错误（含 `gpu.status === 'error'`）、超时、解析失败或降级不可覆盖（如缺 Python 3 时仅请求 `['gpu']` 或 `['process']`）而无任何有效结论 | **`false`** | `true` | **否** | 失败（`acp-outcome.ts:67` 拦截，`context.ts` `failedProbe` 记 `status: 'error'`） |

2. **`ops_server_health_trend`**
   - `inputSchema`：
     - `connectionId`（string，必填）
     - `minutes`（可选 integer，枚举 `[5, 15, 30]`，默认 `30`）
   - 权限与失效校验：入口强校验 `assertInScope(options.scope(), connectionId)`、`options.scopeRevision?.(connectionId)`（缺失拒绝）与 `signal && !signal.aborted`；读取内存缓冲前必须查询 `readConnections()` 验证连接存在、类型为 `ssh`、`connection.updatedAt === scopeRevision` 且与 `HostTrendRing.targetFingerprint` 一致，否则立即清空失效缓存并返回空趋势（或连接修订变化直接报错提示刷新范围）。
   - 返回：`{ connectionId, connectionName, targetRevision, windowMinutes, sampleCount, updatedAt, stats, points, summary, note, evidenceRef: 'health_trend:<uuid>' }`；`points` 按时间均匀抽稀上限 36 点防止膨胀模型上下文；`summary` 为一行趋势摘要（如「近 30 分钟 18 个采样点：CPU 均值 31%/峰值 64%，内存峰值 72%，无 GPU 采样」）；无采样时如实返回 `sampleCount: 0, points: []` 并提示先调用 `ops_server_health`，绝不编造历史。

**既有契约保护与全链路联动**：

- **114 `WRITE_TOOLS` 零变化**：严格保持 **40** 项，`deployment-governance.test.ts` 中 `expect(writes).toHaveLength(40)` 与模块能力（`pages=20, capabilities=98`）全部零改动通过。
- **`tool-contract.test.ts` 前 125 项哈希零变化**：既有 `ops_ssh_metrics`、`ops_host_overview`、`ops_process_list`、`ops_systemd_status`、`ops_network_probe`、`ops_module_*` 均零改动；仅快照末尾新增 2 项（`125 → 127`）。
- **`registry.test.ts`**：`EXPECTED_TOOL_ORDER` 长度为 `127`，`DOMAIN_FACTORIES` 新增 `serverHealth: 2`，原有 17 个领域计数零变化。
- **`acp-cycle.ts`**：`repeatable` 集合精确追加 `'ops_server_health'`、`'ops_server_health_trend'`。
- **`context.ts`**：
  - `guarded()` 审计入参正则纳入 `server_`（入参清空为 `'{}'`，落盘自动通过 `/^\w+:[a-f0-9-]{36}$/` 写入 `evidenceRef`）；
  - `failedProbe` 纳入 `name === 'ops_server_health'`（`outcome?.ok === false` 时记 `status: 'error'`）；
  - `summarizeToolOutcome()` 增加 `ops_server_health` 与 `ops_server_health_trend`（直接取 `summary`）。
- **`acp-outcome.ts`**：沿用行 67 `data.ok === false` 判定，与上表真值表严密对齐。
- **`cross-module.ts`**：在 `explainOnly` 早退分支之后新增独立的只读服务器状态监测提示段，触发正则覆盖 `/服务器|主机|GPU|显存|显卡|nvidia|OOM|inode|网卡|流量|负载|CPU|内存|磁盘|监测|健康/i`，指导 Agent 按需组合调用 `ops_server_health`（支持多主机授权范围内逐一查询汇总）与 `ops_server_health_trend`，缺失项/无 GPU/非 root 受限如实汇报；并在 `cross-module.test.ts` 补充命中断言且保证 `explainOnly` 与既有测试零回归。

## 7. 数据模型与短期趋势存储策略

- **零新数据库 / 零落盘持久化**：严格遵循「不新增独立时序数据库」，30 分钟趋势仅存主进程内存 `Map<connectionId, HostTrendRing>`。
- **`targetRevision` 与内部 `targetFingerprint` 分离**：
  - `HostTrendRing` 内部保存 `targetRevision: string`（`connection.updatedAt`）与 `targetFingerprint: string`（`deployTargetRevision(connection)`）两项字段；
  - 每次写入或读取均核对当前连接的 `deployTargetRevision(connection) === ring.targetFingerprint`，一旦连接地址、端口、账号、主机指纹或 `updatedAt` 发生任何变化，或连接被删除，立即清除该主机的旧内存缓冲，杜绝跨配置串数；
  - 对外契约（快照、历史结果、handoff 核对）统一输出 `targetRevision = connection.updatedAt`。
- **内存上限与淘汰策略**：
  - 单主机保留窗口：`30 分钟`（`1_800_000 ms`），每次写入先淘汰超窗旧点，硬上限 `360` 点（对应 5s 采样满 30 分钟）；
  - 全局主机 LRU 上限：`20` 台主机（超出时淘汰最久未访问主机）；
  - 应用重启后自然清零，面板与 Agent 如实呈现「当前会话尚无趋势点」。

## 8. 权限与安全

1. **固定只读模板防命令注入**：远端采集全部收敛于 `apps/desktop/src/main/connectors/server-health.py`，经 `sshDeploymentExecutor` 使用 `posixQuote` 调用 `/usr/bin/python3 -I -c <program>`，仅 `sections`（白名单枚举）与 `topN`（1–20 整数）经 stdin JSON 传入；Python 内部所有子命令均为硬编码只读常量列表 + `Popen(argv, shell=False, stdin=subprocess.DEVNULL)`，零用户输入进入命令或路径，零公网外联。
2. **禁止隐式提权、僵死挂载与敏感参数读取**：模板绝不调用 `sudo`/`su` 或写操作；进程仅采 `comm` 短名严禁读取 `cmdline`/`args`；`/proc/mounts` 严格排除 `nfs*`/`cifs`/`smb*`/`fuse*`/`autofs`/伪文件系统防 `statvfs` 挂死；`smartctl` 仅扫物理块设备白名单（`sd*`/`nvme*n*`/`vd*`/`hd*`/`xvd*`，最多 8 盘）；模板内置 12s 总截止预算防拖垮主机。
3. **分层清洗与提示注入隔离**：
   - **结构化标识字段**（主机名、OS/内核、网卡名、设备/挂载路径、进程短名 `comm`、systemd 单元名、GPU 型号名、UUID）：仅剥离控制字符与双向隔离字符（`[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]`）+ 长度截断 + `maskSensitive()`，避免 `sshEvidence()` 误伤含 `auth`/`token` 等词的合法服务或路径；
   - **自由文本字段**（OOM 内核日志行、systemd 单元描述、展示说明、SMART/RAID 摘要、原始错误线索）：统一走 `sshEvidence()` 脱敏并做提示注入隔离，汇总 `suspicious: boolean` 并整体标记 `untrusted: true`。
4. **单飞取消隔离与连接资源回收**：
   - 必须先执行 `resolveSshTarget(connectionId, expectedRevision)` 再入单飞池，单飞键绑定 `deployTargetRevision(connection)`；
   - 订阅者独立 `AbortSignal` 引用计数管理，IPC `cancel` 仅取消当前 `event.sender.id` 订阅，全员取消或 15s 总超时才中止底层；
   - 建连与执行共用同一 15s `AbortController`，中止立即销毁 `ssh2.Client`；`main/index.ts` 在 `win.on('closed')` 与 `app.on('before-quit')` 清理在途采集。
5. **防 256 KiB 截断与内存保护**：Python `run_ro` 通过 `Popen` 流式读取并按 `max_bytes` 实时截断并关闭管道，最终单行 JSON 严格 `≤ 64 KiB`（远低于 `ssh.connector.ts` 的 `SCRIPT_OUTPUT_LIMIT = 256 KiB`），连接器二次核验 `result.truncated === false` 与字节上限。
6. **凭据零暴露与面板只读约束**：凭据仅在主进程 `resolveSshTarget` 内部使用；面板零凭据显示、零直接写按钮；「让 Agent 分析」仅写只读草稿与单机作用域，绝不自动发送。

## 9. 验收标准

### 9.1 本地自动化验收（阶段二必达）

1. **契约与治理红线**：
   - `registry.test.ts` 通过：总工具数 `125 → 127`，新增 `serverHealth: 2`，原有 17 域工具计数零变化；
   - `tool-contract.test.ts` 通过：前 125 项工具顺序、名称、读写标记与 `[description, inputSchema]` SHA-256 哈希**零变化**，仅末尾新增 2 项；
   - `deployment-governance.test.ts` 通过：114 `WRITE_TOOLS` 保持 **40** 不变，模块能力保持 `pages=20, capabilities=98`。
2. **离线 Python 模板单测（`server-health.py.test.ts`）**：
   - 覆盖全 6 类（含 `process.threadCount`）与按需组合 `sections` 采集；
   - 覆盖多卡 NVIDIA GPU（含 ECC/温度/功耗/进程）、`no_gpu`、`driver_missing`（附受控建议）、`permission_denied`、`error`；
   - 覆盖 12s 总截止预算触发时主动跳过增强项并记入 `missing[]`、`smartctl` 仅扫白名单物理块设备且上限 8 盘、`/proc/mounts` 排除 `nfs4`/`cifs`/`fuse`/`autofs`/伪文件系统、零公网 DNS 请求；
   - 覆盖 `Popen` 流式按 `max_bytes` 截断与超大模拟输出（`> 256 KiB`）下 stdout 仍严格 `≤ 64 KiB` 单行 JSON，且进程零 `cmdline` 凭据泄露。
3. **连接器、模型与服务层单测（`server-health.model.test.ts` & `server-health.service.test.ts`）**：
   - 验证 `targetRevision === connection.updatedAt` 与内部 `targetFingerprint === deployTargetRevision(connection)` 严格分离；
   - 验证先 `resolveSshTarget` 再入单飞池、单飞多订阅者独立取消（窗口 A 取消不影响 Agent 订阅，全员取消才销毁 `ssh2.Client`）、建连阶段超时/中止销毁 `ssh2.Client`、`cancelServerHealthByOwner` 与 `cancelAllServerHealth` 清理；
   - 验证分层清洗：结构化标识（如 `oauth2-proxy.service`）保留原名不被 `sshEvidence` 整行抹除，自由文本中 canary 凭据与提示注入被清除；
   - 验证 `ok` 真值表全部 4 类场景（含缺 Python 3 时同 `ssh2.Client` 降级调用 `readSshMetrics(client)`，仅查 `['gpu']` 返回 `ok: false`）；
   - 验证 30 分钟内存环（360 点/20 主机 LRU/`targetFingerprint` 变化清空/删除连接清空）与双入口同源一致性。
4. **MCP 工具与 AI 联动单测（`server-health-tool.test.ts` & `cross-module.test.ts`）**：
   - 验证 `ops_server_health` 与 `ops_server_health_trend` 均强校验 `assertInScope + scopeRevision + signal`，`ops_server_health_trend` 读前核对 `readConnections()` 与 `targetFingerprint`；
   - 验证 `evidenceRef` 分别为 `health:<uuid>` 与 `health_trend:<uuid>` 并正确写入审计，`ops_server_health_trend` 返回 `summary`；
   - 验证 `read_only` / `draft` 模式免审批放行、`ok: false` 触发 `failedProbe` 与 `acp-outcome.ts:67`、`repeatable` 复验；
   - 验证 `cross-module.ts` 对「服务器 / GPU / 显存 / 显卡 / nvidia / OOM / inode / 网卡 / 流量 / 负载 / 监测 / 健康」均命中提示段，且不破坏 `explainOnly` 与既有测试。
5. **前端 Store、SVG 与隔离 Smoke 走查（`server-health.store.test.ts` + `smoke-server-health.cjs` + `smoke-navigation.cjs`）**：
   - 验证链式 `setTimeout` 轮询（非 `setInterval`）、主动 `cancel` 不计入连续失败 3 次暂停、切主机/离页/页面不可见自动暂停；
   - 验证磁盘总览卡同时展示最高容量与最高 inode、点击任意总览卡下钻到对应分项详情、30 分钟原生 SVG 趋势图、空态/无 GPU/降级态/错误态、浅深主题与 `1100px` 窄屏；
   - 验证三大联动：「让 Agent 分析」校对 `updatedAt` 且不覆盖草稿、「创建定时巡检」与「设置告警阈值」跳转后侧栏高亮正确（`IconRail` `'prefill'`）、预填名 `≤ 40` 字符、GPU/inode 告警诚实标注仅支持 4 项基础指标；
   - 验证 `smoke-navigation.cjs` 同步 Mock `serverHealth:*` 并通过全导航走查。
6. **工程硬门禁**：`npm run typecheck`、隔离构建（`opswharf-118/build`）与全量非集成单测全部通过，既有功能无回归。

### 9.2 真机 Linux 与 GPU 联调项（明确标注「待联调」）

以下项需真实 Linux 宿主机与 NVIDIA GPU 硬件环境验证，**在无真机前明确标为「待联调」**，不得以离线 Mock 冒充真机通过，完成后由研发与「船检」在 `test-report.md` 归档实测证据：

- **[待联调-1]** 真实 Linux CPU 主机（Ubuntu 22.04/24.04、Debian 12 或 Rocky/AlmaLinux 9）：验证 6 类全量采集（含单核使用率、磁盘 I/O、网卡速率、线程数、本地 DNS 检查）、无 GPU 真实提示及非 root 账号受限项降级。
- **[待联调-2]** 真实 NVIDIA GPU Linux 主机（单卡及多卡，含驱动与计算任务）：验证 `nvidia-smi` 实时利用率、显存、温度、功耗/风扇、ECC 错误与 GPU 占用进程采集，并与 117 部署的 Ollama/vLLM 服务联测面板数值与 Agent 证据一致性。
- **[待联调-3]** 真实无驱动 NVIDIA 主机 / 最小化无 Python 3 Linux 主机：验证 `driver_missing` 受控建议展示与同连接 `readSshMetrics` 降级路径。
- **[待联调-4]** 真实桌面会话长时间（≥ 10 分钟）5s/10s 链式轮询压测：验证切主机、最小化窗口与断网恢复时轮询暂停/恢复，确认远端无残留 Python 进程与 SSH 僵尸连接。
- **[待联调-5]** 真实模型多轮联调：点击面板「让 Agent 分析」后确认 Agent 调用 `ops_server_health` / `ops_server_health_trend` 与面板数值一致、多主机授权范围内逐一对比汇总，并验证跳转「创建定时巡检」「设置告警阈值」完整保存闭环。

## 10. 关键架构决策（已按「灯塔」评审拍板收敛，零安全例外、零既有契约变更）

| # | 议题 | 已收敛实施方案 |
|---|---|---|
| Q1 | 规划文档基线与补充条款 | 已直接核对主仓库未入库规划文件 `G:/agent运维工具/docs/261224新功能开发计划.md`（§3 P0.1、§6.6、§6.7），其补充要求（`process` 线程数、磁盘总览卡体现最高 `inode` 与卡片点击下钻、关键服务/端口可达性复用既有只读工具、Agent 多主机授权范围内逐一汇总、面板聚焦单机监测）已全部吸收收敛，无遗留条款。 |
| Q2 | 新增只读 MCP 工具拆分粒度 | 采用 **2 个只读工具**：`ops_server_health`（按需 6 类实时采集）+ `ops_server_health_trend`（只读本地 30 分钟内存趋势，零额外 SSH 开销，含 `summary`），追加于 `EXPECTED_TOOL_ORDER` 末尾（`125 → 127`，`serverHealth: 2`），前 125 项哈希零变化，`WRITE_TOOLS` 保持 40 不变。 |
| Q3 | 监测面板自动刷新默认值 | 选中主机后自动采集 1 次快照，自动刷新默认设为 **「关闭」**（用户主动手动切换 `5s / 10s / 30s`），采用链式 `setTimeout` 避免意外持续轮询生产主机。 |
| Q4 | 「创建定时巡检」「设置告警阈值」联动落点与指标边界 | 直达现有 `ScheduledView` / `AlertsView` 打开预填弹窗（名称截断 `≤ 40` 字符、`IconRail` 将 `'prefill'` 按 `view` 高亮），一期不改动 `AlertMetric` 与 `inspection-templates.ts`；UI 与弹窗明示 GPU/inode 暂不支持告警阈值（当前仅支持 4 项基础主机指标）。 |
| Q5 | 基础 DNS 连通性探测策略 | **零公网外联**：仅解析 `/etc/resolv.conf`（统计 nameserver 与有效配置）+ 本机 `hostname`/`localhost` 本地解析，严禁向任何公网域名或外部地址发起探测。 |
| Q6 | 目标机缺少 `/usr/bin/python3` 降级策略 | 在 `server-health.connector.ts` **同一 `ssh2.Client` 连接内**降级复用 `readSshMetrics(client)`，标记 `pythonAvailable: false, degraded: true` 并将未覆盖项写入 `missing[]`；若请求维度均无法被基础指标覆盖则返回 `ok: false`。 |
| Q7 | 110/111 `modules/gateway.ts` 页面枚举边界 | 一期不改 `modules/gateway.ts`（保持 `pages=20, capabilities=98`），严格守住前 125 项 MCP 工具哈希零变化与 `deployment-governance.test.ts` 零回归红线。 |
