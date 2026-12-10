# 045 技术方案

> 关联：[spec.md](./spec.md)

## 1. 方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A 复用 SSH + docker CLI | 通过现有 SSH 连接执行固定 `docker` / `docker compose` 命令，参数逐项转义；Compose 文件经 SFTP 上传 | 不引入新依赖；复用 044 的审批、输出流、超时取消；权限与目标机账号一致；命令可审计 | 依赖目标机 Docker CLI；需解析 CLI 文本 / JSON；命令拼接必须严格转义 | **采用** |
| B Docker Engine HTTP API | 通过 SSH 端口转发访问 `/var/run/docker.sock` 或 TCP，使用 `dockerode` | 结构化返回，无需 CLI | 引入新依赖；socket / TLS / 凭据管理复杂；攻击面更大；Compose 仍需 CLI 或自行编排 | 否决 |
| C 本地 Docker socket | 仅管理本机 Docker | 实现最简单 | 与「远程运维」定位冲突，无法管理目标机 | 否决 |

选择 A 的关键理由：045 的目标是「在已有 SSH 主机上受控部署」，而不是做通用 Docker 客户端。复用 044 已经验证过的执行骨架，边际成本最低，也最符合现有安全模型。

## 2. 目录影响

| 层 | 文件 | 改动 |
|---|---|---|
| Shared | `shared/api.ts` | 新增 Docker / Deploy 类型、IPC 参数与 `DeployEvent` |
| Preload | `preload/index.ts` | 暴露 `docker:*`、`deploy:*`，订阅 `deploy:event` |
| Main Connector（新） | `main/connectors/docker.connector.ts` | 固定命令构造、SSH exec、JSON 解析、日志截断、daemon 探测 |
| Main Service（新） | `main/services/docker.service.ts` | 只读浏览、容器动作预览 / 执行、对象复核 |
| Main Service（新） | `main/services/deploy.service.ts` | 部署 prepare / execute / cancel、步骤编排、健康检查、历史与审计 |
| Main Model（新） | `main/services/deploy.model.ts` | 纯函数：项目名校验、内容哈希、步骤规划、Compose 解析、健康判定 |
| Main Repository（新） | `main/models/deploy.repository.ts` | `deployments.json` 原子写、版本文件归档与 5 版滚动 |
| Main Controller（新） | `main/controllers/docker.controller.ts` | 注册 IPC 与事件广播 |
| Main Entry | `main/index.ts` | 注册 controller |
| AI | `main/ai/mcp/tools.ts` | 新增 `ops_docker_ps` / `ops_docker_logs` / `ops_docker_action` / `ops_docker_deploy` |
| View | `renderer/src/components/workspace/DockerWorkspace.tsx`（新） | 容器 / 项目 / 日志 / 部署向导 / 历史 |
| View | `renderer/src/components/workspace/SshWorkspace.tsx` | 新增「Docker」页签 |
| View | `renderer/src/stores/docker.store.ts`（新） | 概览、选中项、部署状态与事件订阅 |
| 测试（新） | `main/services/deploy.model.test.ts`、`docker.connector.test.ts`、`docker.service.test.ts` | 纯函数、命令构造、守卫用例 |
| 测试环境（新） | `tests/d3/docker-compose.yml` | Docker-in-Docker + SSH 测试主机（`127.0.0.1:22023`） |

依赖方向不变：View → Controller → Service → Connector / Repository。Docker 连接器只依赖 `ssh.connector` 的 `connectSshClient` 与 `posixQuote`，不感知 UI。

## 3. 命令构造与解析

所有命令由「固定骨架 + 逐项转义参数」组成，禁止把用户输入拼成一条 shell 字符串。

| 用途 | 命令骨架 |
|---|---|
| daemon 探测 | `docker version --format '{{json .Server.Version}}'` |
| 容器列表 | `docker ps -a --no-trunc --format '{{json .}}'` |
| 容器日志 | `docker logs --tail <tail> --timestamps <id>` |
| 容器指标 | `docker stats --no-stream --format '{{json .}}'` |
| Compose 列表 | `docker compose ls --all --format json` |
| Compose 服务 | `docker compose -p <project> --project-directory <dir> -f <file> ps --format json` |
| Compose 校验 | `docker compose -p <project> -f <file> --env-file <env> config --format json` |
| Compose 部署 | `docker compose -p <project> -f <file> --env-file <env> up -d --no-build --remove-orphans` |
| Compose 日志 | `docker compose -p <project> -f <file> logs --tail <tail>` |
| HTTP 健康 | `curl -fsS --max-time 5 --output /dev/null --write-out '%{http_code}' <url>` |

约束：

- 容器 ID：`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`；项目名：`^[a-z0-9][a-z0-9_-]{0,62}$`。
- 路径、URL、项目名、镜像名全部经 `posixQuote`；`cd`、`exec`、`export` 等骨架字符是常量。
- 远程路径：`<home>/.opswharf/deploy/<connectionId>/<project>/v<N>/`；写入前对 home 做 `realpath` 并确认目标位于其下。
- 只读命令超时 8 秒；部署命令默认 5 分钟、上限 15 分钟；输出统一 256 KB 截断。
- 解析优先 JSON；旧版本 Compose 不支持 `--format json` 时，回退到 `docker ps` 推断并给出「Compose 版本过低」提示，不静默猜测。

## 4. 部署流程

```text
prepare
  ├─ 校验连接为 SSH、在 scope 内
  ├─ 校验项目名、Compose ≤256KB、环境变量键名合法
  ├─ 上传临时 compose 文件后执行 `config --format json`（只做校验）
  ├─ 解析镜像、端口、风险配置
  └─ 生成 preview：hash(compose + env + health + timeout + connectionId)，60 秒有效

execute
  ├─ 复核 preview、哈希、有效期、生产连接名
  ├─ 版本号 = 项目已有最大版本 + 1
  ├─ 归档 Compose 到 userData，上传 compose.yaml 与 .env 到远程受管目录
  ├─ 步骤 1 预检：daemon、config、端口冲突、磁盘空间
  ├─ 步骤 2 上传配置
  ├─ 步骤 3 部署：`compose up -d --no-build --remove-orphans`，实时输出
  ├─ 步骤 4 健康：按窗口轮询 compose 服务或 HTTP 探针
  ├─ 步骤 5 结果：写历史与审计
  └─ finally：删除远端 .env；compose.yaml 保留供日志 / 重新部署
```

步骤状态机：

```text
pending → running → succeeded
                 ↘ failed → 后续步骤 skipped
                 ↘ cancelled（用户取消或超时）
```

- 任一步失败后不再执行后续步骤；已执行步骤保留真实状态。
- 健康检查失败视为整个部署失败（`status=failed`，`healthStatus=failed`）。
- 取消与超时不自动回滚；状态保留 `cancelled` / `failed`，并记录已执行步骤。

## 5. 健康检查

| 类型 | 判定 |
|---|---|
| `compose` | 轮询 `compose ps --format json`：所有服务处于 running / exited(0)，且健康状态不为 `unhealthy`；无 healthcheck 的服务视为健康 |
| `http` | 轮询 `curl` 返回 2xx / 3xx；超时、非 2xx、连接失败都算失败 |

- 观察窗口默认 60 秒，范围 10 秒–10 分钟；间隔默认 3 秒，范围 1–30 秒。
- 窗口结束仍未通过 → `failed`。
- 健康检查只证明「容器 / 探针可用」，不证明业务链路完整；文案不得写成「发布成功」而应写「部署完成 · 健康检查通过」。

## 6. 持久化

- `deployments.json` 使用 `models/json-file.ts` 的原子写与串行读改写，最多 200 条，超出裁剪最旧。
- 版本文件按 `<connectionId>/<project>/v<N>.yaml` 存放，每个项目保留最近 5 个版本；滚动删除旧版本文件与记录关联。
- 启动时读取历史，将所有 `running` 记录改为 `interrupted`，步骤中 `running` 改为 `failed`，不自动续跑。
- 环境变量值不落盘；历史中仅保留键名列表。
- 部署输出只保留尾部 32 KB；容器日志不持久化。

## 7. 审批与安全

- 复用 009 / 044 的审批接口：`prepare` 返回 `previewId`，`execute` 携带 `approvalId` 与 `confirmedName`。
- 生产环境 `requiresProdConfirm=true`；主进程校验，UI 绕过无效。
- Agent 工具 `kind='execute'`，强制 `ask`；工具内部先生成 preview，再走既有 ACP 审批。
- 容器动作执行前重新读取容器列表，确认 ID / 名称 / 当前状态；对象变化则拒绝并提示刷新。
- 命令白名单在连接器入口统一校验，Service 不得绕过；`rm / rmi / prune / down / system / swarm / plugin / exec / build / push / login` 直接拒绝，不进入审批。
- 高风险 Compose 配置只在预览中告警，不承诺静态拦截全部恶意配置；与 044「审批可见全文、未批准不执行」保持一致。

## 8. 测试策略

- `deploy.model.test.ts`：项目名、哈希稳定性、步骤规划、Compose JSON 解析、健康判定、版本滚动。
- `docker.connector.test.ts`：命令构造与转义、容器 ID 校验、JSON 解析、截断、超时错误文案。
- `docker.service.test.ts`：scope 外拒绝、非 SSH 拒绝、对象变化拒绝、审批过期 / 哈希不一致拒绝。
- `deploy.service.test.ts`：prepare / execute 两阶段、生产确认、取消、失败步骤、健康失败不标成功。
- D3 真机验收：`tests/d3/docker-compose.yml` 提供 Docker-in-Docker + SSH（`127.0.0.1:22023`），覆盖 spec 的 P1–P14、R1–R12。
- 回归：`npm run typecheck`、`npm run build`、`npm test`，并确认 044 脚本执行与审批链路不退化。

## 9. 风险与应对

| 风险 | 应对 |
|---|---|
| Compose CLI 输出格式随版本变化 | 固定验收版本；解析失败给出可读提示，不猜测 |
| SSH 通道中断导致部署状态不确定 | 状态记 failed / interrupted；不自动重试；提示人工核对 |
| 环境变量值进入日志 | 命令不回显 env；`.env` 文件 0600；审计只记键名；输出按现有脱敏规则处理 |
| 归档 Compose 含敏感信息 | 界面警告；文件 0600；后续评估 safeStorage 加密 |
| 容器动作竞态（列表后对象变化） | 执行前复核对象；不一致则拒绝 |
| 部署超时后远端仍继续 | 终止通道并标记失败；文案说明可能仍在执行，不宣称已停止 |
| 大输出拖垮主进程 | 统一 256 KB 截断；日志 `--tail` 上限 500 行 |
