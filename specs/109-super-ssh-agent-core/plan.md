# 109 实施计划

1. 在 `apps/desktop/src/main/connectors/ssh-maintenance.py` 实现固定 Linux 操作，复用 `deployment-executor.ts` 的命令转义、超时、取消及非交互 SSH 通道。在 `services/ssh-maintenance.ts` 校验回执，在 `ssh-evidence.ts` 过滤敏感信息与疑似指令。
2. 在 `ai/mcp/tools/maintenance.tools.ts` 维护短期计划和任务模板。主进程绑定真实目标、修订、任务、参数与预检快照。复用现有审批弹层及连接锁，执行端重新计算现场状态。
3. 在 `ssh-guard.ts` 复核范围和授权。调整 `ssh.tools.ts`、`docker.tools.ts` 与脚本、服务、存储治理服务。脚本全文单独加密归档。治理、审计和任务结果判定同步更新，避免把未验证回执记为成功。
4. 在隔离用户目录验证 AI 治理开关，通过模拟连接器和临时文件覆盖正常与拒绝路径。回归部署、发布、K8s、SFTP、导航、任务进度、工作流和巡检。

## 风险与回退

优先在 AI 治理中禁用对应写工具。已提交的请求可能在断线或取消后继续影响主机，应先核对原回执和实际状态。配置恢复需要远程备份仍在，新增文件不自动删除。系统包、服务、缓存及通用脚本由运维人员依据现场状态处理。旧工作区入口可继续使用。
