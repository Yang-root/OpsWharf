# 091 SFTP 取消 home 目录限制验收

2026-12-18 · [规格](spec.md) · [实施计划](plan.md) · [验收清单](tasks.md)

## 结果

- SSH 工作台 SFTP 的上传、下载、新建目录、目录浏览与兼容上传/下载接口不再校验 home 边界，改为由登录账号的操作系统权限决定：有权限即可操作 `/opt` 等任意目录，权限不足时返回 SFTP 服务端可读错误。
- 远程路径语法校验保留：非空、以 `/` 开头、不超过 1024 字符、不含控制字符与 `; | \` $(`；路径仍经 realpath 解析。
- 面板底部提示更新为「远程路径权限由登录账号决定 · 拖拽文件到对侧即可传输」，远程路径输入占位符改为 `/`。
- Agent 写文件工具 `writeConnectionFile`（`ops_ssh_write_file`）仍保留 home 限制、审批与 256 KB 上限，未受本次调整影响。
- 未新增 IPC 字段、数据持久化或第三方依赖；终端、脚本、Docker、发布等其他能力未改动。

## 隔离验证

在 apps/desktop 中使用本地依赖，构建输出为 node_modules/.cache/opswharf-090-check/build。

| 检查 | 结果 |
|---|---|
| npm run typecheck，electron-vite build 指定隔离目录 | 通过 |
| npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3 | 164 个文件，1,346 项全部通过 |
| 定向 src/main/services/ssh-sftp-paths.test.ts、ssh-guard.test.ts | 3 + 17 项通过 |
| smoke-sftp-graphical | 图形化 SFTP 双栏、拖拽与工具条传输走查通过 |

测试使用临时本地目录、模拟 SFTP 会话与模拟远端节点，未连接真实 root 主机验证 `/opt` 写入；实际写入结果取决于目标服务器账号权限与目录权限。
