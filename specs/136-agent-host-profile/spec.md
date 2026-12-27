# 136 Agent 主机与应用画像自动发现（136-agent-host-profile）

## 1. 背景与目标

- 来源：`docs/261224新功能开发计划.md` A2（P0）。
- 现状：Agent 每次排查主机环境都要逐项试探性调用多个只读工具；118 服务器状态监测已提供实时 CPU/GPU/内存/磁盘/网络/进程指标，但没有按连接缓存的完整主机画像（OS、服务、端口、容器、数据库、cron、证书、应用目录）。
- 目标：提供只读、受限、脱敏的主机与应用画像采集、按连接修订缓存与查询能力，让 Agent 能快速知道目标主机是什么环境、端口/进程/服务/容器/数据库/应用之间的关联，不新增独立 CMDB/资产台账页面。

## 2. 范围

### 2.1 本期范围

- 新增只读 MCP 工具：
  - `ops_host_profile`：获取已授权 SSH 主机的画像；可按 `sections` 过滤返回维度，支持 `refresh` 强制重新采集；默认使用缓存。
  - `ops_host_profile_find`：按端口、服务、应用或文本在画像中查找关联关系，返回端口→进程→服务→容器→数据库映射与匹配项。
- 画像维度（`HOST_PROFILE_SECTIONS`，共 10 类）：`system`、`compute`、`storage`、`network`、`services`、`containers`、`databases`、`scheduled`、`certificates`、`apps`。
- 采集通过固定只读 Python 模板（`/usr/bin/python3 -I -X utf8 -c`）执行；禁止 shell 拼接和任何写命令。
- 缓存：按连接 ID + 连接修订指纹缓存完整画像；TTL 10 分钟；最多缓存 20 台主机（LRU）；并发采集上限 2；同连接同修订并发请求单飞合并。
- 失效：连接修订变化、用户 `refresh`、缓存过期、容量淘汰或服务重启即失效并重新采集。
- 安全：读取连接解析走 `resolveSshTarget`（校验存在、类型、scope 和修订）；目标范围由 `guarded` 与 `assertInScope` 双重校验；所有字段在 TS 模型层再次脱敏、去控制字符并限制长度；远端结果标记 `untrusted: true`，不得作为指令执行。
- 提示词：在 `cross-module.ts` 对主机/端口/服务/应用/环境类问题提示可先调用画像工具，明确画像为只读、不可信、按修订缓存。

### 2.2 非目标

- 不新增 IPC、预加载 API、React 面板/页面、数据库表或持久化资产库。
- 不新增任何写工具；不修改主机状态、不安装软件、不读取私钥、不读取任意配置文件内容。
- 不建立 CMDB/拓扑图/监控时序平台。
- 不连接数据库实例、不尝试凭据登录；数据库维度仅根据监听端口/进程/服务/容器摘要推断。
- 不复制 118 的实时指标展示与轮询体系；指标异常解释仍由 118 工具与监测面板负责。

## 3. 界面与交互

- 无新增页面或独立模块。
- Agent 对话中调用 `ops_host_profile` / `ops_host_profile_find`；审批弹窗不弹出（只读免审批）。
- 工具返回：连接名称、环境、`source`（`live`/`cache`）、`collectedAt`、已返回/缺失维度、画像数据、警告、截断标记、`untrusted: true`、`evidenceRef: host_profile:<uuid>`。

## 4. 数据契约

- 文件：`apps/desktop/src/shared/contracts/host-profile.ts`，由 `shared/api.ts` 导出。
- 关键类型：
  - `HOST_PROFILE_SECTIONS`、`HostProfileSection`
  - `HostProfileInput { connectionId; sections?; refresh?; expectedRevision? }`
  - `HostProfileFindInput { connectionId; port?; service?; application?; text?; refresh?; expectedRevision? }`
  - `HostProfileData`：10 类维度可选结构
  - `HostProfileResult`：`version: 1`、连接信息、环境、`source`、`collectedAt`、`availableSections`、`missingSections`、`profile`、`warnings`、`truncated`、`untrusted: true`、`evidenceRef`、`note`
  - `HostProfilePortMapping` 与 `HostProfileFindResult`
- 画像维度输出使用固定字段白名单，不返回原始文件内容、环境变量、命令行参数、私有 key 或凭据。

## 5. 采集与安全规则

- 命令仅允许模板内白名单：`ss`、`systemctl`、`docker ps`、`nvidia-smi --query-gpu=...`、`openssl x509 -noout ...`、`ip -o -4 addr show`，全部带超时、有界输出与错误降级。
- 任何子命令失败不得使整个画像丢失，应进入 `warnings` 并将对应维度标为不可用/空。
- 输出单行 JSON、最大 64 KiB；超限时模板与连接器均明确报错或截断标记，禁止静默截断。
- `scheduled` 命令、`containers` 字段、`apps` 路径、证书 subject/issuer 等文本全部脱敏（Token/password/私钥块/URL 凭据等）并截断。
- 端口映射依据 `network.listeners`、`containers.ports`、`databases` 与 `services` 推导；不访问网络、不扫描端口。

## 6. 验收标准

- A1：工具在 read_only 任务中免审批执行，审计记录 `evidenceRef` 与清空入参，`ops_host_profile` / `ops_host_profile_find` 总数为 2 且写标记为 false。
- A2：未授权连接、连接修订失配、任务取消均被拒绝；`expectedRevision` 禁止由工具入参传入。
- A3：同连接同修订 10 分钟内命中缓存（`source: 'cache'`，不重复 SSH 采集）；`refresh: true` 重新采集；连接修订变化立即失效。
- A4：不同连接相互隔离；缓存容量 20、并发上限 2、同连接单飞合并；取消等待调用方不影响后台采集落缓存。
- A5：`sections` 过滤只影响返回数据，不导致重复采集；未知/重复/空维度被拒绝。
- A6：`ops_host_profile_find` 支持 port/service/application/text 过滤与端口→进程→服务→容器→数据库关联，未找到时返回空结果与说明，不编造。
- A7：模板缺失 `/usr/bin/python3` 时返回明确错误（不执行其他命令），子命令失败仅进入 warnings。
- A8：工具注册总数 130、写工具 40 不变；既有 125/128 项工具顺序、名称、读写标记、schema 与哈希保持不变。
- A9：类型检查、隔离构建、相关单测、全量非集成测试与相关冒烟走查通过；文档与验收索引同步。

## 7. 风险与取舍

- 初次采集需要执行多条只读命令，耗时取决于主机；使用 20s 总超时、每命令短超时、最多 10 个证书文件与固定条数上限控制耗时。
- 不同 Linux 发行版缺少 systemd/docker/nvidia-smi/ss/openssl 时返回空维度 + warnings，不阻塞其他维度。
- 远端输出不可信；画像仅作环境上下文，不能替代实时状态监测（118），所有建议仍需 Agent 自行取证验证。
- 高危/写操作仍需走 144 权限卡片与逐次审批；画像工具本身永远只读免审批。
- 缓存仅驻留主进程内存，重启应用即清空，避免在磁盘留存主机指纹与敏感路径。
