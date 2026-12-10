# 045 Docker Compose 受控部署

> 状态：待评审　　spec 编号：045　　对应待办：INF-02、INF-06（首场景）、OPS-11（最小）、BASE-02 / BASE-05 / BASE-06（最小）
> 关联：[待开发功能清单](../../docs/运维Agent待开发功能清单.md)（阶段 B）、[044 受控脚本执行](../044-controlled-script-execution/spec.md)、[009 写操作与审批](../009-write-ops/spec.md)、[010 SFTP / 隧道 / 监控](../010-sftp-tunnel-monitor/spec.md)

## 背景与目标

044 已经交付受控脚本执行：脚本库、两阶段审批、SSH 独立执行通道、实时输出、超时取消、验证脚本、运行历史与审计。在此基础上，下一阶段最自然的执行场景是 **Docker Compose 部署**：它比单条脚本更接近真实发布动作，又能复用现有 SSH 连接、审批与审计骨架。

当前缺口：

- **看不到**：项目没有 Docker 工作区，无法浏览目标机上的容器、Compose 项目、健康状态与日志。
- **没法受控部署**：只能用 SSH 终端手敲 `docker compose up`，没有预览、没有版本绑定、没有健康验证、没有部署历史。
- **成功语义不清**：`docker compose up -d` 返回 0 只代表命令执行成功，不代表服务健康；现有流程没有「部署后观察」的位置。

目标：在已有 SSH 连接上提供 **Docker Compose 受控部署闭环**——浏览 → 配置 → 预检 → 预览审批 → 部署 → 健康验证 → 历史与审计。首期限定应用在线、逐次人工确认，不宣称无人值守、自动修复或数据卷回滚。

## 首期决策

| 决策点 | 结论 |
|---|---|
| 目标系统 | 仅 Linux + Docker Engine + Compose v2；Windows / Podman 后续评估 |
| 连接方式 | 复用现有 SSH 连接，通过 `docker` CLI 执行；不新增连接类型、不开放 Docker TCP / socket |
| 部署单元 | 一个 Compose 项目（单个 `compose.yaml` + 可选环境变量） |
| 镜像来源 | 只使用已有镜像（`--pull missing`）；不做镜像构建、推送、Registry 登录 |
| 环境变量 | 由用户在执行时输入，仅本次部署使用；不持久化值，只记录键名 |
| 健康检查 | Compose 服务健康状态或 HTTP 探针；首期不做任意健康命令 |
| 审批粒度 | 每次部署单独审批，绑定 Compose 内容、环境变量、健康检查、超时与目标连接哈希 |
| 回滚 | 仅支持「按上一版本 Compose 重新部署」，仍需重新审批；不触碰数据卷 |
| 清理 | 首期不提供 `compose down`、不删除镜像 / 容器 / 卷 |
| 在线条件 | 应用在线时执行；应用退出后任务不继续 |

## 范围

**做**

- Docker 浏览：daemon 版本、容器列表、Compose 项目与服务、容器日志尾部、容器基础指标。
- 容器动作：`start` / `stop` / `restart`，固定白名单，逐次预览审批。
- Compose 部署：选择本地 `compose.yaml` 或粘贴内容（≤256 KB），填写项目名、环境变量、健康检查与超时。
- 预检：daemon 可用、Compose 配置合法、项目名合法、镜像可解析、端口冲突与磁盘空间提示。
- 两阶段审批：`prepare` 生成 60 秒预览与内容哈希，`execute` 复核有效期、哈希与生产连接名。
- 步骤时间线：预检 → 上传配置 → 部署 → 健康检查 → 结果，逐步记录状态与耗时。
- 健康验证：部署完成后按观察窗口轮询，只有健康通过才标记 `succeeded`；失败标记 `failed` 并保留证据。
- 历史与审计：部署摘要最多 200 条，保留最近 5 个 Compose 版本；每次执行写审计，不含环境变量值与 Compose 全文。
- 取消与超时：默认部署超时 5 分钟、上限 15 分钟；取消后状态为 `cancelled`，不冒充成功。
- Agent 工具：只读 `ops_docker_ps`、`ops_docker_logs`，执行类 `ops_docker_action`、`ops_docker_deploy`，全部走现有 scope 与审批链路。

**不做**

- 不做 Kubernetes / Swarm / MinIO / 云资源编排（后续 spec）。
- 不做镜像构建、推送、Registry 凭据管理。
- 不做 `compose down`、`rm`、`rmi`、`prune`、卷删除、`system` / `swarm` / `plugin` 等破坏性命令。
- 不做多主机、多环境批量部署与定时/自动部署。
- 不做预授权自动修复、无人值守、应用退出后继续执行。
- 不做任意健康检查命令；需要执行检查脚本时走 044 的受控脚本通道。
- 不承诺 Compose 内容中不存在用户主动写入的敏感信息；界面与文档明确要求使用环境变量。

## 用户故事

1. 作为运维，我打开一台已配置 SSH 的主机，切到「Docker」页签，能看到正在运行的容器和 Compose 项目；点开一个容器能看到状态、端口和最近日志。
2. 作为发布人，我选择 `compose.yaml`、填写测试环境变量与健康检查，预览里能看到完整配置、镜像、端口、哈希和风险提示；确认后看到步骤时间线和实时输出。
3. 作为负责人，部署命令成功后健康检查失败时，任务显示「部署完成 · 健康检查未通过」而不是成功；历史里能查到失败步骤和日志尾部。
4. 作为安全审查者，我能确认：容器 ID 与项目名经过校验、命令按参数逐个转义、环境变量值不落盘、生产环境必须输入连接名、破坏性命令被白名单拒绝。

## 界面与交互

SSH 工作区新增「Docker」页签（与终端、目录、脚本并列）。

| 区域 | 内容 |
|---|---|
| 顶部 | Docker daemon 版本与连通状态、刷新按钮；不可用时显示可读原因 |
| 左栏 | 「容器」/「Compose 项目」两个分段；显示状态点、名称、镜像摘要 |
| 主区（容器） | 状态、镜像、端口、创建时间、健康状态、日志尾部（最近 500 行）；操作按 start / stop / restart |
| 主区（项目） | 服务列表、状态、健康、镜像；「部署」「查看日志」 |
| 部署向导 | ① 配置（Compose 文件/粘贴、项目名、环境变量键值、健康检查、超时）② 预览确认 ③ 执行与结果 |
| 历史 | 最近 200 条部署摘要；按项目/状态筛选；详情含步骤、健康结果、日志尾部；可「按上一版本重新部署」 |

交互要求：

- 容器动作与部署都必须先弹出预览确认，展示目标连接、环境、对象、参数或 Compose 全文、内容哈希前 12 位。
- 生产环境（`env=prod`）必须输入连接名才能确认；取消或输入不符不发请求。
- 预览中环境变量只显示键名，值以 `••••` 代替；哈希包含值，修改任一值都会使旧预览失效。
- Compose 中包含 `privileged`、`network_mode: host`、挂载 `/var/run/docker.sock`、`cap_add`、`pid: host` 等高风险配置时，在预览中显示警告，不静默执行。
- 部署中可取消；取消后保留已产生输出，状态为 `cancelled`，不显示成功。
- 健康检查失败时顶部状态为「部署完成 · 健康检查未通过」，颜色按失败处理；步骤时间线指向失败步骤。
- 「按上一版本重新部署」复用历史 Compose 内容，但仍需重新填写环境变量并重新预览审批。
- 应用重启后，未完成的部署显示为 `interrupted`，不自动续跑。

## 接口契约

`shared/api.ts`：

```ts
export type DockerContainerAction = 'start' | 'stop' | 'restart'
export type DockerHealthState = 'healthy' | 'unhealthy' | 'starting' | 'none'

export interface DockerContainerInfo {
  id: string
  name: string
  image: string
  state: 'running' | 'exited' | 'paused' | 'restarting' | 'created' | 'dead'
  status: string
  ports: string
  project: string
  service: string
  health: DockerHealthState
  createdAt: string
}

export interface DockerComposeService {
  name: string
  image: string
  state: string
  health: DockerHealthState
}

export interface DockerComposeProject {
  name: string
  status: string
  services: DockerComposeService[]
}

export interface DockerOverview {
  version: string
  containers: DockerContainerInfo[]
  projects: DockerComposeProject[]
}

export interface DockerLogsResult {
  text: string
  truncated: boolean
}

export interface DockerActionPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  containerId: string
  containerName: string
  action: DockerContainerAction
}

export type DeployStatus =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
export type DeployStepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
export type DeployHealthStatus = 'skipped' | 'passed' | 'failed'
export type DeployHealthType = 'compose' | 'http'

export interface DeployEnvVar {
  key: string
  value: string
}

export interface DeployHealthInput {
  type: DeployHealthType
  /** type=http 时必填，仅允许 http / https */
  url?: string
  /** 观察窗口，默认 60 秒，范围 10 秒–10 分钟 */
  windowMs: number
  /** 轮询间隔，默认 3 秒，范围 1–30 秒 */
  intervalMs: number
}

export interface ComposeDeployInput {
  connectionId: string
  project: string
  composeContent: string
  env: DeployEnvVar[]
  health: DeployHealthInput
  /** 部署超时，默认 5 分钟，范围 30 秒–15 分钟 */
  timeoutMs: number
  /** 按历史版本重新部署时传入，用于记录来源 */
  baseVersion?: number
}

export interface DeployPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  project: string
  version: number
  composeContent: string
  images: string[]
  ports: string[]
  envKeys: string[]
  warnings: string[]
  health: DeployHealthInput
  timeoutMs: number
  contentHash: string
}

export interface DeployStep {
  id: string
  label: string
  status: DeployStepStatus
  startedAt: string | null
  finishedAt: string | null
  detail: string
}

export interface DeploySummary {
  id: string
  connectionId: string
  connectionName: string
  env: Environment
  project: string
  version: number
  contentHash: string
  status: DeployStatus
  healthStatus: DeployHealthStatus
  steps: DeployStep[]
  origin: 'ui' | 'agent'
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  approvalId: string | null
}

export interface DeployDetail extends DeploySummary {
  logs: string
}

export interface DeployEvent {
  deployId: string
  type: 'output' | 'update'
  chunk?: string
  status?: DeployStatus
  step?: DeployStep
}
```

新增 IPC：

```ts
'docker:overview'      : (input: { connectionId: string }) => Promise<DockerOverview>
'docker:logs'          : (input: { connectionId: string; containerId: string; tail?: number }) => Promise<DockerLogsResult>
'docker:prepareAction' : (input: { connectionId: string; containerId: string; action: DockerContainerAction }) => Promise<DockerActionPreview>
'docker:executeAction' : (input: { previewId: string; approvalId?: string; confirmedName?: string }) => Promise<{ ok: boolean; message: string }>

'deploy:prepare'       : (input: ComposeDeployInput) => Promise<DeployPreview>
'deploy:execute'       : (input: { previewId: string; approvalId?: string; confirmedName?: string }) => Promise<{ deployId: string }>
'deploy:cancel'        : (deployId: string) => Promise<void>
'deploy:list'          : (input?: { connectionId?: string; project?: string; limit?: number }) => Promise<DeploySummary[]>
'deploy:detail'        : (deployId: string) => Promise<DeployDetail>
```

推送事件新增 `deploy:event`（`DeployEvent`）。

Agent 工具：

```ts
ops_docker_ps      // 只读：overview / containers / projects
ops_docker_logs    // 只读：容器日志尾部
ops_docker_action  // execute：start / stop / restart，强制 ask
ops_docker_deploy  // execute：Compose 部署，强制 ask
```

执行类工具内部先生成 preview，再由现有 ACP 审批弹层确认；审批详情展示 Compose 全文、镜像、端口、环境变量键名、健康检查、超时与目标连接。无窗口、会话失效、审批超时、preview 过期或哈希不一致一律拒绝。

## 执行链路

```text
Docker 页签 / Agent 工具
      ↓
只读：docker version / ps / compose ls / logs（固定命令，8 秒超时）
      ↓
部署 prepare：校验连接、scope、项目名、Compose 大小与语法 → 解析镜像/端口 → 风险提示
      ↓
生成 preview（哈希 + 60 秒有效期，环境变量值不回显）
      ↓
UI 确认 / ACP 审批（生产环境需输入连接名）
      ↓
execute：复核哈希与有效期 → SFTP 上传 compose.yaml / .env 到受管目录
      ↓
docker compose up -d --no-build --remove-orphans（实时输出，256 KB 上限）
      ↓
健康检查（compose 服务健康 / HTTP 探针，观察窗口内轮询）
      ↓
成功 / 失败 / 取消 → 步骤与日志尾部落历史 → 写审计 → finally 删除 .env
```

## 数据模型

| 文件（userData） | 内容 | 上限 |
|---|---|---|
| `deployments.json` | 部署摘要、步骤、健康结果、审计关联 | 200 条，超出滚动删除最旧 |
| `deploy-files/<connectionId>/<project>/v<N>.yaml` | 归档的 Compose 内容，用于历史查看与按版本重新部署 | 每项目最近 5 版；单文件 ≤256 KB |

约束：

- 远程受管目录：`<home>/.opswharf/deploy/<connectionId>/<project>/v<N>/`，权限 0700；`compose.yaml` 由服务端生成，不使用用户输入作为文件名。
- 环境变量写入远端 `.env`（0600），部署结束后在 `finally` 中删除；本地不保存值，只在历史中记录键名。
- `contentHash` 覆盖 Compose 内容、环境变量键值、健康检查、超时与目标连接；任一变化都使旧 preview 失效。
- 项目名仅允许 `^[a-z0-9][a-z0-9_-]{0,62}$`；用于路径前再次 `realpath` 校验必须位于受管目录内。
- 不保存容器日志全文；历史只保留部署输出尾部 32 KB。
- 凭据、连接密码、私钥、环境变量值不进入审批详情之外的任何持久化文件与模型上下文。

## 权限与安全

- **Fail closed**：未审批、审批超时、无窗口、preview 过期、哈希不一致、连接不是 SSH、scope 外、项目名非法、Compose 超限——一律不执行。
- **命令白名单**：只允许 `docker version`、`docker ps`、`docker logs`、`docker stats`、`docker compose ls / ps / config / logs / up`；`up` 固定附加 `-d --no-build --remove-orphans`。`rm / rmi / prune / down / system / swarm / plugin / exec / build / push / login` 永久拒绝。
- **参数转义**：容器 ID 仅允许 `^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`；项目名、路径、URL 等均通过 `posixQuote` 逐项转义，禁止拼接 shell 字符串。
- **对象复核**：执行容器动作前重新读取容器列表，确认 ID 与名称仍然匹配；不存在或状态不符返回可读错误。
- **生产确认**：`env=prod` 必须输入连接名，复用 009 的 `requiresProdConfirm` 规则。
- **敏感信息**：环境变量值只在审批弹层中显示为掩码并参与哈希；审计与历史只记录键名；Compose 内容可归档到本地，但界面明确提示不要在 Compose 中硬编码密码。
- **高风险配置提示**：`privileged`、`network_mode: host`、`/var/run/docker.sock` 挂载、`cap_add`、`pid: host` 等在预览中警告；不承诺静态拦截所有高风险配置，审批人需自行判断。
- **超时与取消**：部署超时先终止当前 SSH 通道，状态记为 `failed`（超时原因）；取消记为 `cancelled`。两者都不自动回滚，不宣称容器已恢复原状。
- **审计**：来源 `deploy` / `docker`，记录目标连接、项目、版本、哈希、审批、步骤、健康结果与来源（ui / agent）；不记录环境变量值、Compose 全文与容器日志。

## 验收标准

**正向**

| 编号 | 场景 | 预期 |
|---|---|---|
| P1 | D3 Docker 主机打开 Docker 页签 | 显示 daemon 版本、容器与 Compose 项目，8 秒内返回 |
| P2 | 查看运行中容器 | 状态、镜像、端口、健康状态正确 |
| P3 | 查看容器日志 | 返回最近 500 行，超限标记 truncated |
| P4 | 执行容器 restart | 预览显示连接、容器与动作；确认后容器重启成功 |
| P5 | 选择合法 Compose 并预览 | 展示全文、镜像、端口、哈希、风险提示；环境变量仅显示键名 |
| P6 | 部署到测试环境并健康通过 | 步骤全部 succeeded，状态 succeeded，健康 passed |
| P7 | 部署命令成功但健康检查失败 | 状态 failed，健康 failed，步骤定位到健康检查 |
| P8 | 部署历史 | 最近 200 条可查，含版本、哈希、步骤、健康与日志尾部 |
| P9 | 按上一版本重新部署 | 复用历史 Compose，仍需重新填写环境变量与预览审批 |
| P10 | Agent 调用 `ops_docker_ps` / `ops_docker_deploy` | 只读直接返回；部署弹审批并展示全文，批准后执行 |
| P11 | 生产连接部署 | 未输入连接名不能确认；输入正确后才执行 |
| P12 | 部署中取消 | 状态 cancelled，保留已产生输出，不显示成功 |
| P13 | 应用在部署中重启 | 重启后该部署显示 interrupted，不自动续跑 |
| P14 | 部署结束 | 远端 `.env` 已删除，`compose.yaml` 与受管目录保留 |

**拒绝**

| 编号 | 场景 | 预期 |
|---|---|---|
| R1 | 连接不是 SSH 或 daemon 不可用 | 拒绝并给出可读原因（未安装 Docker / 无权限） |
| R2 | Agent 使用 scope 外连接 | 拒绝，模型收到原因，无执行记录 |
| R3 | 项目名含 `/`、`..`、大写或超长 | 保存与部署均拒绝 |
| R4 | Compose 超过 256 KB 或不是合法 YAML | 预览前拒绝 |
| R5 | 端口冲突 / 磁盘空间不足 | 预览显示警告；不阻断，由审批人决定 |
| R6 | 未 prepare 直接 execute，或 preview 过期 | 拒绝 |
| R7 | prepare 后 Compose 或环境变量被修改 | 哈希不一致，提示重新预览，不执行 |
| R8 | 审批拒绝 / 超时 / 无窗口 | 不执行，审计记录 denied |
| R9 | 尝试执行 `rm`、`rmi`、`prune`、`down`、`exec`、`system` 等 | 服务层直接拒绝，不进入审批 |
| R10 | 容器 ID 含路径字符或注入字符 | 校验失败，不发起命令 |
| R11 | 取消 / 超时后远端状态未确认 | 不显示成功，文案提示容器可能仍处于中间状态 |
| R12 | Compose 中声明 `privileged` 等高风险配置 | 预览显示警告；未批准不执行（不承诺静态拦截所有恶意配置） |

**回归**

- SSH 终端、SFTP、主机指标、隧道、044 脚本执行与审批不退化。
- 009 写操作审批、042 SSH 指纹与 TLS 用例不退化。
- `npm run typecheck` / `build` / `test` 全绿；D2 / D3 集成测试通过。

## 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 目标机 Docker CLI / Compose 版本差异 | `compose ls --format json`、`ps --format json` 输出不兼容 | 解析失败时退回逐服务读取并提示版本要求；验收固定 Docker 27 + Compose v2 |
| 远程用户无 docker 权限 | 所有动作失败 | 首次探测明确提示「当前用户不在 docker 组或 daemon 未启动」，不进入审批 |
| Compose 中硬编码敏感信息 | 归档文件泄露 | 界面警告使用环境变量；本地文件权限 0600；审计不含全文；后续评估加密归档 |
| 健康检查通过但业务仍异常 | 误判成功 | 明确健康检查只覆盖 Compose 健康 / HTTP 探针；业务验证后续由 OPS-11 扩展 |
| 部署中断留下半启动容器 | 状态不确定 | 记录 failed / cancelled 与已执行步骤，不自动回滚；提示人工核对 |
| 端口冲突检查依赖 `docker ps` | 可能漏报主机其他进程占用 | 仅作为警告，不阻断 |
| 首期不提供 `compose down` | 清理不便 | 文档说明使用目标机或后续 spec；验收环境由测试脚本清理 |
| Agent 获得部署能力 | 误操作风险 | 强制 ask、scope 校验、生产连接名确认、审计；写工具默认不注册的既有约束保持不变 |

**待定**

1. 是否在 045 内提供 `compose down`（不带 `-v`）？首期不做，后续按真实清理需求单独立项。
2. 是否支持镜像构建与 Registry 登录？不做，依赖目标机已构建 / 已登录。
3. 是否把部署结果接入趋势与仪表盘？后续复用 029 / 028 的只读统计，不在本 spec 内。
4. 是否需要部署通知（告警渠道）？后续与 ChatOps（AIO-10）一起评估。
5. Compose 归档是否加密？首期明文存于 userData（0600），后续评估 safeStorage 加密。
