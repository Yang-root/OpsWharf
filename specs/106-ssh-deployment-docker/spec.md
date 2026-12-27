# 106 SSH 直连环境与 Docker 部署

按[261219 计划第 6、12 节](../../docs/261219新功能开发计划.md)分步交付。T106-1 为只读预检，T106-2～7 的写入、验证和回滚契约见下文。

## 首批用户任务

用户在 Agent 中明确选择一台 SSH 主机，询问该机是否具备 Docker Compose 部署条件，列出需要的 TCP 端口。工具返回同一主机的只读检查结果、阻塞原因及需人工确认的缺口。只使用现有对话与工具记录，不改专业页面，不向 Copilot 开放。

## 契约

- 新增只读工具 `ops_env_probe({connectionId, ports?})`。仅允许已授权连接，ports 最多 32 个互不重复的 1～65535 整数，仅比对目标机本地 TCP 监听表。禁止传入脚本、主机地址和凭据。
- 共享类型 `DeployProbeInput`、`DeployProbeReport` 位于 shared/contracts/deploy.ts。报告包含目标编号及修订、时间、OS/版本/架构、资源、权限、组件、所请求端口、阻塞项和提示。无数据用 null 或 unknown，禁止透出原始 stdout/stderr。无新增 IPC、数据库或依赖。
- 范围校验、连接修订、主机密钥校验与审计沿用已有入口。仅执行固定只读命令，Docker 显式检查目标机本地 socket。禁止提升权限、写入、远程扫描、下载和修改配置。

## 验收

1. 支持矩阵按计划第 6.2 节，首批为 x64。CentOS 7 提示兼容风险，未验证镜像源前阻断自动初始化。未知系统、组件缺失、权限不足、端口冲突与关键数据不可用均明确阻塞。
2. 只读检查完成与部署成功分开报告。主机级检查不代替后续 Compose 内容、镜像、项目、审批和业务验证。
3. 越界、参数非法、修订过期不发起 SSH。超时、截断、无效结果不返回成功，连接在成功和异常路径均释放。错误不含秘密。
4. 运行定向测试、全量非集成、构建及已有走查。预检本身不安装 Docker，不执行部署或回退，不开发拓扑 B。

## 2026-12-20 续建 T106-2～7

使用现有 Agent 对话、审批窗口、任务回执和部署历史。新入口仅向已选 SSH 连接开放，本机 Linux 适配器不授予模型本机权限。

| 工具 | 输入与结果 |
|---|---|
| ops_env_init_plan | connectionId、可选 registryMirror、配对的 logMaxSizeMB 和 logMaxFiles。返回 Docker 初始化计划与配置变化项 |
| ops_env_init_apply | connectionId、planId、planHash。审批后按计划安装、配置、验证，失败恢复配置 |
| ops_deploy_plan | 沿用 ops_docker_deploy 的 Compose 输入，增加可选 rollbackVersion。只读计划不上传文件 |
| ops_deploy_execute | connectionId、planId、planHash。审批后沿用部署服务校验、上传、执行与观察 |
| ops_deploy_status | connectionId、deployId。只读返回同主机的部署、验证与回退记录，不返回原始日志 |
| ops_deploy_logs | connectionId、deployId。返回保留日志行数、错误匹配数和本地记录引用 |
| ops_deploy_verify | connectionId、deployId。对最新 Agent 部署对应项目连续采样两次，不改历史状态 |
| ops_deploy_rollback | connectionId、deployId、rollbackVersion、health 和原 env、timeoutMs。对最新失败部署单独审批，校验同目标成功版本并恢复 |

DeploymentPlan 只公开目标、修订、期限、步骤、影响、恢复动作与哈希。私有输入在主进程短时保存。计划单次消费，审批窗口显示计划哈希，生产环境强制二次确认。过期、拒绝、范围变化、目标修订变化或并发冲突均不执行。旧 ops_docker_deploy 复用计划执行链路。取消或结果未知不重放。

Docker 初始化要求已授权的 root SSH、systemd、Python 3 和主机现有可信软件源。禁止隐式 sudo、移除冲突包、关闭防火墙或改用户组。配置合并日志轮转选项和指定的 HTTPS 镜像加速站点，先备份和校验，失败恢复并重新验活。软件包安装不可自动撤销时交给人工。Compose 仅在审批中明确指定可验证的同目标历史版本、且本次健康检查明确失败时自动恢复。使用原内容哈希核对版本、环境变量、健康设置与目标，拒绝猜配。回滚独立编号、单独验证，不能将初始失败改判成功。
