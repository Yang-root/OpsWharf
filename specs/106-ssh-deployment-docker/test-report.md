# 106 SSH 初始化与 Compose 部署验证

## 2026-12-20 T106-2～7 本地验收

基于 develop 的 0665e80 与工作区改动，使用隔离构建和临时目录，未连接业务主机、未运行真实包管理器、未调用真实模型。

### 使用与实现

重启桌面开发进程后，在 Agent 中明确选择 SSH 目标。可先发送“只生成 Docker 初始化计划，日志轮转 20 MiB × 3，不执行”。需要写入时另行明确要求执行该计划，在审批窗口核对主机、环境、变更与恢复动作。计划有效期为五分钟，拒绝后也必须重新生成。初始化和应用部署分别审批。

1. `connectors/deployment-executor.ts` 适配本机子进程与 SSH，支持超时、取消与输出上限。模型仅能调用已选 SSH 目标的固定动作。
2. `connectors/docker-init.py`、`services/docker-init.service.ts` 通过 SSH 运行固定脚本。需要 root、/usr/bin/python3、systemd 和已配置的可信 Docker CE 仓库。使用 apt-get 或 dnf，识别已装组件，合并日志轮转与用户指定的 HTTPS 镜像加速站点，保留其他配置。校验后原子替换，备份位于 /etc/docker/daemon.json.opswharf-时间戳-哈希前缀。校验服务、开机启动、引擎版本、套接字访问与 Compose 主版本。包名和校验参数参考 [Ubuntu 安装说明](https://docs.docker.com/engine/install/ubuntu/)、[RHEL 安装说明](https://docs.docker.com/engine/install/rhel/) 和 [dockerd 参数](https://docs.docker.com/reference/cli/dockerd/)。
3. `shared/contracts/deploy.ts`、`services/deployment-plan.service.ts`、`deployment-lock.ts`、`ai/mcp/tools/deployment.tools.ts` 和 `ai/engine.ts` 共用单次计划，绑定目标修订、参数、版本与审批。最多暂存 32 份。主进程在审批前后复查范围和策略，生产环境强制二次确认。只读计划不上传文件，端口与 Compose 规范化校验在批准后立即执行。工具共 69 个，Docker 域 15 个。旧 ops_docker_deploy 复用同一套审批与执行逻辑。
4. `services/deploy.service.ts`、`deploy.model.ts`、`connectors/docker.connector.ts` 对 Agent 部署固定目标机本地 Docker 套接字，上传并复查服务、镜像和 TCP 端口。通过 compose up --pull missing 拉取缺失镜像。预期服务需持续运行，连续两次采样通过才报成功。指定 HTTP 时两次也须通过 HTTP。日志摘要只含留存行数、错误匹配数和记录引用。独立复验仅检查当前容器状态，不改原结论。
5. 只有计划明确包含 rollbackVersion、原部署健康检查明确失败且归档与原成功回执一致时，才自动恢复一次。断连、取消、无法读取状态、回滚失败等情形转人工核对。手动恢复仅针对同目标最新失败部署，需独立审批。旧版本环境变量、超时及健康配置必须与原哈希一致。恢复创建新版本，保存原失败和恢复编号。

### 执行记录

工作目录为 `apps/desktop`，构建输出为 `node_modules/.cache/opswharf-106-verified/build` 的绝对路径。

| 命令 | 结果 |
|---|---|
| `node scripts/smoke-deploy-docker.cjs` | 10 个测试文件、119 项 Vitest 和 6 项 Python 临时目录测试通过 |
| `npm.cmd run typecheck` | 通过 |
| `electron-vite build --outDir <绝对输出路径>` | 通过，原 incident-topology 同时静态和动态导入的提示仍在 |
| `vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3` | 184 个文件、1,520 项通过，包含上述 Vitest 专项 |
| `electron scripts/smoke-<名称>.cjs <绝对输出路径>` | navigation、sftp-graphical、alert-trace、deployment-preview、agent-task-progress、workflow、inspection-plan 全部退出 0。部署断开为主动模拟 |

已核对工具参数契约快照与注册表计数，修正旧审批模拟和 Docker 工具计数后重新全量验证。专项覆盖越界、只读、拒绝、撤权、重放、过期、版本漂移、锁冲突、日志过滤、端口占用、回执缺失、取消、缺少预期服务、原配置恢复、回滚成功和失败。Python 测试使用替代命令，验证实际临时文件内容及幂等性。

### 待实机确认与边界

- 首批预检放行 x86_64 的 Ubuntu 22.04/24.04、Debian 12、Rocky Linux 和 AlmaLinux 8/9、CentOS Stream 9。未逐系统验证包可用性。CentOS 7、ARM64、非标准套接字和无 root 的初始化均不自动执行。不会添加软件仓库、修改 sudoers、用户组、防火墙、数据目录或代理。未实现指定包版本和 CentOS 7 兼容安装。
- 本机适配器仅在主进程提供。写锁按同一桌面进程中的连接编号互斥，无法防止不同连接别名、其他客户端或人工同时改同一台机器。断开 SSH 不能保证远端已经停止。初始化发生不完整恢复时，需人工核对服务及已装软件包，不自动卸载。
- Compose 恢复范围是项目配置，不恢复数据卷，不保证浮动标签仍指向原镜像。使用固定摘要可降低镜像漂移风险。未覆盖实际仓库拉取、数据迁移、长时重启计数、TCP 或自定义命令探针。请勿在 Compose 正文内写入秘密，正文会出现在审批和部署归档中。
- 实机验收宜使用可重建的隔离 Linux 虚机，先验证只读、拒绝和重复执行，再确认安装前后差异、备份、服务状态及容器端口。部署已知健康版本后，用不可通过的健康检查验证恢复记录。另测 SSH 中断后仅查询原记录、恢复失败后人工接管。未经实机验证，不据此宣称生产可用。

## T106-1 首批预检验证记录

2026-12-20，基于 develop 的 0665e80 与工作区改动。仅覆盖 T106-1。

### 使用

重启桌面开发进程后，切到 Agent，选择一个已授权 SSH 目标，发送“只读检查这台主机能否部署 Docker Compose，核对 TCP 端口 80、443，列出阻塞项，不安装不部署”。工具名为 `ops_env_probe`。报告中的未监听仅代表采样时未发现监听，不能保证防火墙已放行或外部可访问。

### 实现与验证

共享契约位于 `shared/contracts/deploy.ts`。主进程通过 `deploy-probe.connector.ts`、`deploy-probe.service.ts` 和 SSH 工具工厂处理。现有部署、发布、专业页面和 Copilot 均未改动执行流程。

- 通过 SSH 连接器模拟回执，实际调用注册表、权限包装、只读服务和解析器。25 项预检测试覆盖授权、参数、连接变更、连接失败、超时、空结果、截断、字段过滤、系统矩阵、组件权限与 TCP 冲突。
- 在本机用 Git Bash 和替代命令检查固定脚本语法并验证 Ubuntu 24.04 样例、IPv4/IPv6 监听提取。未连接真实 SSH 或调用外部模型。
- 首次全量测试出现 1 项工具契约快照差异。逐项核对后，仅在原 60 项末尾增加只读工具 `ops_env_probe`，必填字段为 `connectionId`。更新快照后全量非集成测试通过，182 个文件、1,496 项。

### 首批验证边界

在 `apps/desktop` 执行 `npm.cmd run typecheck`、`electron-vite build --outDir <绝对输出路径>`、`vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3`，均通过。输出路径为 `node_modules/.cache/opswharf-106-final/build`。使用 `electron scripts/smoke-<名称>.cjs <绝对输出路径>` 复测 navigation、sftp-graphical、alert-trace、deployment-preview、agent-task-progress、workflow 和 inspection-plan，七项均通过。任务进度走查退出时出现一条 GPU 诊断，断言通过且退出码为 0。部署断开和单源异常是测试主动注入。

现阶段检查标准本地 Docker 套接字、主目录可写性及剩余空间，沿用 1 GiB 预警值作为本报告的阻塞阈值。CPU、内存只判断能否获取与是否大于零。尚未验证项目实际资源需求、镜像源、非标准套接字、提权、DNS 和时间同步。CentOS 7 需要人工核验。报告不自动触发部署，也未更改原部署接口的门禁。后续任务见 [任务表](tasks.md)。
