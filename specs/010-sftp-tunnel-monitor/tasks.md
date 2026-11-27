# 010 任务清单

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 契约扩展 | `shared/api.ts` 新增 SFTP/隧道/监控类型；preload 暴露 7 个方法 | 完成 |
| T2 | 路径与端口守卫 | `ssh-guard.ts` 新增 home 白名单、目录名、端口、主机校验；单测通过 | 完成（7 项新用例） |
| T3 | SFTP 连接器 | `uploadSshFile` / `downloadSshFile` / `mkdirSsh` / `writeSshFile`；错误中文化 | 完成 |
| T4 | SFTP 服务与通道 | 上传/下载对话框、白名单、新建目录；`ssh:upload` / `download` / `mkdir` | 完成 |
| T5 | 监控采样 | 连接建立后 5s 采样、120 点环形缓冲、网络速率差分、`ssh:metricsHistory` | 完成 |
| T6 | 隧道服务 | 独立连接、127.0.0.1 监听、端口校验、列表/关闭/退出与窗口清理 | 完成 |
| T7 | Agent 工具 | `ops_ssh_list_dir`、`ops_sftp_write`（审批 + 审计）；256 KB 内容上限 | 完成 |
| T8 | SSH 界面 | 上传/下载/建目录、选中态、监控面板、隧道对话框 | 完成（待手工验收） |
| T9 | 验证与归档 | typecheck / test / build；P4-08 至 P4-12 手工清单；`test-report.md` | 进行中（自动通过，人工待验收） |

## 依赖与顺序

- T1 → T2 → T3 → T4 → T5/T6 → T7 → T8 → T9。
- T7 依赖 T4/T5 的服务函数与 009 的审批通道。

## 验证记录

- `npm run typecheck`：通过。
- `npm test`：90 passed / 15 skipped；ssh-guard 新增 home 越界、前缀目录、目录名、端口与主机校验 7 项；指标解析新增网络汇总断言。
- `npm run build`：通过（main 123.96 kB / preload 3.13 kB / renderer 2020.55 kB）。
- P4-08 至 P4-12 需真实 SSH 目标机，待集中验收。
