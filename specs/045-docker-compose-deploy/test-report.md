# 045 Docker Compose 受控部署 · D3 真机验收报告

- 日期：2026-12-10
- 结论：**通过**。daemon、容器、日志、restart、部署成功、健康失败、取消、超时、破坏性命令拒绝、生产确认、重启中断均已覆盖；D3 集成用例 14/14 通过。验收中发现并补齐的 R5（端口冲突 / 磁盘空间预览警告）已复测通过。
- 范围说明：本轮为**服务层 / 连接器真机验收**；T9 的 Electron 界面手工走查与 Agent 真实审批会话不在本轮自动化范围内，分别由界面手工验收与 `docker-tool.test.ts` 覆盖。

## 1. 环境

| 项 | 值 |
|---|---|
| 宿主机 | Windows + Docker Desktop（WSL2） |
| 宿主机 Docker | 29.9.3 |
| D3 验收主机 | `tests/d3/docker-compose.yml`，privileged Docker-in-Docker |
| SSH 入口 | `127.0.0.1:22023`，用户 `ops`，密码 `ops_test_pwd` |
| 目标机 Docker | 27.5.1 |
| 目标机 Compose | 2.33.0 |
| 目标机内核 | Linux 6.18.58.1-microsoft-standard-WSL2 |
| 基础镜像 | 启动时从 D3 自身 rootfs 导入 `d3/busybox:local`，不依赖外网 Registry |
| 预置工作负载 | Compose 项目 `d3-seed`：`api`、`worker` 两个常驻容器 |

D3 目录：

- [docker-compose.yml](../../tests/d3/docker-compose.yml)
- [Dockerfile](../../tests/d3/Dockerfile)
- [entrypoint.sh](../../tests/d3/entrypoint.sh)

## 2. 复现步骤

```powershell
# 1. 启动 D3 验收主机
docker compose -f tests/d3/docker-compose.yml up -d --build

# 2. 等待健康
docker inspect --format '{{.State.Health.Status}}' d3-dind

# 3. 执行真机验收用例
cd apps/desktop
$env:OPS_TEST_D3='1'
npx vitest run src/main/services/docker.service.integration.test.ts --reporter=verbose
```

默认 `npm test` 会跳过 D3 用例（需显式 `OPS_TEST_D3=1`），避免 CI 在无 Docker 环境误跑。

## 3. 执行结果

```text
Test Files  1 passed (1)
     Tests  14 passed (14)
  Duration  65.12s
```

| 用例 | 耗时 | 结果 |
|---|---:|---|
| P1 8 秒内读取 daemon、容器与 Compose 项目 | 527 ms | 通过 |
| P2/P3 容器元数据与日志尾部 | 766 ms | 通过 |
| P4 restart 经预览确认后生效，非法动作与容器 ID 被拒绝 | 13.9 s | 通过 |
| R9 破坏性容器动作在服务层直接拒绝 | 543 ms | 通过 |
| R5 端口冲突在预览中告警，不阻断预览 | 2.6 s | 通过 |
| P5 预览展示镜像、端口、哈希、环境变量键名与风险提示 | 3.9 s | 通过 |
| P6/P14 部署成功、健康通过，远端只保留 compose.yaml | 3.3 s | 通过 |
| P7 部署命令成功但健康失败时，整体标记 failed | 13.2 s | 通过 |
| P9 按历史版本重新部署复用归档并递增版本 | 4.2 s | 通过 |
| P11 生产连接必须输入正确连接名 | 4.4 s | 通过 |
| P12 部署中取消后状态为 cancelled | 1.8 s | 通过 |
| R11 健康检查观察窗口超时后 failed | 13.1 s | 通过 |
| P13 启动恢复将 running 改为 interrupted | 40 ms | 通过 |
| R6 未 prepare 或 preview 不存在时拒绝执行 | 1 ms | 通过 |

P4 耗时较长来自容器 restart 的实际停止/启动；P7、R11 耗时来自 10 秒健康观察窗口。

## 4. 验收映射

### 4.1 T10 必验项

| 要求 | 证据 | 结果 |
|---|---|---|
| daemon 探测 | P1：读取 Docker 27.5.1，总耗时 527 ms | 通过 |
| 容器列表 | P1/P2：`d3-seed-api-1` 状态、镜像、项目/服务标签正确 | 通过 |
| 日志 | P3：返回 `d3-api heartbeat`，`truncated=false` | 通过 |
| restart | P4：预览 → 确认 → `StartedAt` 变化 | 通过 |
| 部署成功 | P6：5 个步骤全部 `succeeded`，健康 `passed` | 通过 |
| 健康失败 | P7：整体 `failed`，健康步骤 `failed`，结果步骤 `skipped` | 通过 |
| 取消 | P12：状态 `cancelled`，未标记成功 | 通过 |
| 超时 | R11：HTTP 探针 10 秒窗口超时，整体 `failed` | 通过（健康观察窗口超时） |
| 破坏性命令拒绝 | R9：`rm/rmi/prune/down/exec/system/swarm/plugin/build/push/login` 均拒绝 | 通过 |
| 生产确认 | P11：未输入连接名拒绝；正确连接名后部署成功 | 通过 |
| 重启中断 | P13：`running` → `interrupted`，`running` 步骤 → `failed`，日志保留 | 通过（仓储恢复路径） |

### 4.2 其它验收项

| 编号 | 证据 | 结果 |
|---|---|---|
| P5 预览 | 镜像、空端口、64 位哈希、环境变量键名；预览不含明文值；`privileged` 产生警告 | 通过 |
| P8 历史 | 部署后按连接/项目查询，摘要与详情可读；200 条裁剪由 `deploy.repository.test.ts` 覆盖 | 部分（真机查询 + 单测裁剪） |
| P9 重新部署 | 读取归档 Compose，版本递增，重新预览 | 通过 |
| P14 清理 | 远端 `compose.yaml` 存在，`.env` 不存在 | 通过 |
| R3 项目名 | `../bad` 拒绝 | 通过 |
| R4 Compose 合法性 | 非法 YAML 在预览阶段拒绝 | 通过 |
| R5 端口 / 磁盘 | 占用 18080 后预览出现端口冲突警告；`df -kP` 可用空间低于 1 GB 时告警 | 通过 |
| R6 未预览执行 | `missing-preview` 拒绝 | 通过 |
| R9 破坏性动作 | 11 个动作全部拒绝 | 通过 |
| R10 容器 ID 注入 | `../../etc/passwd` 拒绝 | 通过 |
| R12 高风险配置 | `privileged: true` 预览显示警告 | 通过 |

### 4.3 未在本轮真机执行

| 项 | 原因 | 现有覆盖 |
|---|---|---|
| P10 Agent 真实审批链路 | 需要完整 ACP / 模型会话与人工审批 | `docker-tool.test.ts` 8 个用例：scope、审批拒绝、全文展示、批准执行 |
| R1 daemon 不可用 / 非 SSH | D3 内停 daemon 会破坏后续用例 | `docker.service.test.ts` 非 SSH；`docker.connector.test.ts` daemon/权限错误映射 |
| R2 scope 外 | 属 Agent 工具层 | `docker-tool.test.ts` |
| R7 预览后内容被篡改 | `pendingDeploys` 为进程内私有状态，外部无修改入口 | 执行时重新计算哈希并比对；无外部集成路径可注入 |
| R8 审批拒绝 / 超时 / 无窗口 | 属 Agent 审批层 | `docker-tool.test.ts` 拒绝与 denied 审计 |
| 整体部署超时（30 秒） | 未构造稳定的慢 `compose up` 场景 | 已覆盖健康观察窗口超时；整体超时分支由 `startComposeUp` 超时实现，未真机触发 |
| T9 界面手工走查 P1–P14 | 本轮无 GUI 自动化 | 界面已构建并通过 typecheck/build；需人工连接 D3 走查 |

## 5. 回归基线

- `npm run typecheck`：通过
- `npm run build`：通过
- `npm test`：73 个测试文件通过、632 个用例通过、48 个跳过（含 D3 用例默认跳过）
- D3 真机：14 个用例通过

## 6. T11 回归结果

| 回归项 | 命令 / 范围 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 |
| 构建 | `npm run build` | 通过 |
| 全量单测 | `npm test` | 73 个文件、632 个用例通过，48 个跳过 |
| 044 脚本执行与审批 | D2 `script.service.integration.test.ts` | 9/9 通过 |
| SSH 指纹 / SFTP / 指标 | D2 `ssh.connector.integration.test.ts` | 5/5 通过 |
| D2 MySQL / PostgreSQL / Redis | 三个 connector 集成套件 | 16/16 通过 |
| 009 写操作审批 | 全量单测中的 SQL guard / write guard | 通过 |
| 042 SSH 安全 | 全量单测中的 SSH / connection security | 通过 |

回归中发现并修复了 044 的一个竞态：脚本上传阶段调用取消会被误判为「运行不存在」。修复方式是在 `executeScriptRun` 返回前先占位 `activeRuns` 并记录取消意图，执行通道建立后立即取消。修复后 044 P5 取消用例恢复通过。

验收中还补齐了 R5：预览阶段读取现有容器端口与 `df -kP` 可用空间，端口冲突或可用空间不足 1 GB 时给出警告但不阻断；新增 3 个纯函数单测与 1 个 D3 端口冲突用例，均已通过。

## 7. 清理

```powershell
# 停止并删除 D3 验收环境
docker compose -f tests/d3/docker-compose.yml down
```

集成用例在 `afterAll` 中清理 `d3-acc-*` 项目容器与远端受管目录，保留 `d3-seed` 供界面浏览。
