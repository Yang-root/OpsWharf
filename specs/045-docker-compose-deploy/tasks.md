# 045 任务拆分

> 每个任务 ≤ 1 天；完成标准必须可判定。

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 定义接口契约 | `shared/api.ts` 增加 Docker / Deploy 类型、`DeployEvent` 与 `docker:*` / `deploy:*` 通道类型；`DesktopApi` 与 preload 类型同步；typecheck 通过 | 完成 |
| T2 | Docker 只读连接器 | 新增 `connectors/docker.connector.ts`：daemon 探测、容器列表、日志、Compose 列表与服务、固定命令与参数转义、JSON 解析、8 秒超时、输出截断；单测覆盖命令构造与解析 | 完成 |
| T3 | 容器动作与两阶段审批 | `docker.service.ts`：`prepareAction` 生成 60 秒预览，`executeAction` 复核有效期、哈希、生产连接名与对象状态；只允许 start / stop / restart；单测覆盖对象变化与审批拒绝 | 完成 |
| T4 | Compose 部署执行器 | `deploy.service.ts`：上传 compose / .env 到受管目录、`compose config` 预检、`compose up -d --no-build --remove-orphans`、实时输出、超时与取消、finally 删除 .env；单测覆盖路径校验与失败步骤 | 完成 |
| T5 | 健康检查与步骤状态 | `deploy.model.ts`：Compose 健康轮询与 HTTP 探针、观察窗口、步骤状态机；健康失败时状态为 failed，不标记成功；单测覆盖通过 / 失败 / 超时 | 完成 |
| T6 | 部署持久化 | 新增 `models/deploy.repository.ts`：`deployments.json` 原子写与 200 条裁剪、版本文件每项目保留 5 版、启动时将 running 改为 interrupted；单测覆盖滚动与重启恢复 | 完成 |
| T7 | IPC 与事件推送 | 新增 `controllers/docker.controller.ts` 并注册；preload 暴露 `docker:*` / `deploy:*`；`deploy:event` 推送步骤、输出与状态；非法参数无旁路 | 完成 |
| T8 | Agent 工具 | 新增 `ops_docker_ps`、`ops_docker_logs`（只读）与 `ops_docker_action`、`ops_docker_deploy`（execute，强制 ask）；校验 scope；审批展示 Compose 全文、目标、环境变量键名与健康检查；单测覆盖 scope 外与审批拒绝 | 完成 |
| T9 | Docker 界面 | SSH 工作区新增「Docker」页签：容器 / Compose 项目浏览、日志、动作预览确认、部署向导、生产连接名确认、步骤时间线、取消、历史与按版本重新部署；手工走查 P1–P14 | 完成（UI 手工走查通过，见 test-report 4.4） |
| T10 | D3 真机验收 | 新增 `tests/d3/docker-compose.yml`（Docker-in-Docker + SSH，`127.0.0.1:22023`）；验证 daemon、容器、日志、restart、部署成功、健康失败、取消、超时、破坏性命令拒绝、生产确认、重启中断；产出 `test-report.md` | 完成 |
| T11 | 回归与收尾 | typecheck / build / test 全绿；044 脚本执行与审批、009 写操作审批、042 SSH 指纹与 TLS、D2 集成不退化；更新开发计划并提交 | 完成 |

## 依赖顺序

T1 → T2 → T3 / T4（并行）→ T5 → T6 → T7 → T8 / T9（可并行）→ T10 → T11。

## 注意

- Compose 文件通过 SFTP 上传，不作为命令参数传递；环境变量写入远端 `.env`（0600），`finally` 删除。
- 所有命令必须「固定骨架 + 逐项转义」；容器 ID 与项目名先过正则，再 `posixQuote`。
- 部署前必须复核 preview 哈希、有效期与生产连接名；任一变化都重新预览。
- 健康检查失败不得标记为成功；文案使用「部署完成 · 健康检查通过 / 未通过」。
- 取消与超时都不自动回滚；状态如实记录，不冒充成功。
- 首期不提供 `compose down`、镜像构建、Registry 登录与卷删除。
- Compose 全文可归档到本地 userData（0600），环境变量值不落盘，审计只记键名。
