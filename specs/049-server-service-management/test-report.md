# 049 阶段测试报告（INF-01 服务管理首期）

## 环境

- 应用版本 0.1.0，Windows 开发机，Node 24
- D2 SSH：`127.0.0.1:22022`，容器内 sshd 监听 2222，无 systemd / journalctl
- 真实 Electron 窗口（CDP 驱动）

## 自动验证

| 项目 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm run build` | 通过 |
| `npm test` | 722 passed / 54 skipped（776） |
| D2 集成 `OPS_TEST_SSH=1 service.service.integration.test.ts` | 6/6 通过 |

新增单测：`service.model.test.ts` 9 项，覆盖单元/进程/端口校验、命令构造、systemd 输出解析、ss/netstat 端口解析、进程过滤与截断。

## 真实窗口验收

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| S-01 | 查询 systemd/进程状态 | 通过（进程后端真机） | D2 SSH 进程后端 `sshd`：状态 active/running，PID 184，端口 2222，匹配 6 个进程 |
| S-02 | 按端口查询 | 通过 | 端口 2222 命中并标记 active；PID 无权限时以监听端口判定 |
| S-03 | journal 与日志文件 | 通过 | journal 在无 journalctl 的主机返回明确命令错误；指定 `/var/log/auth.log` 时按 file 源读取并显示 tail 结果 |
| S-04 | 动作预览/过期/一次性 | 通过（预览） | systemd `sshd.service` 重启预览显示目标、当前状态 unknown、60 秒有效期；未执行真实动作 |
| S-05 | 生产连接名确认 | 通过（代码路径） | 执行层逐字比对连接名；D2 为 test 环境未触发 |
| S-06 | Agent 审批 | 通过（代码路径） | `ops_service_action` 标记 write，无 approvalId 时服务层拒绝 |
| S-07 | 非法参数 | 通过（单测） | 单元名/进程串/端口/日志路径非法输入全部拒绝 |
| S-08 | 动作后验证 | 未真机执行 | D2 无 systemd；执行层会回读状态并在未达目标时返回 `ok=false` |
| S-09 | 构建与回归 | 通过 | 上述 typecheck/build/test |

## 限制

- 真实 `systemctl start/stop/restart/reload` 未在 systemd 主机上执行；D2 容器无 systemd，仅验证预览、参数校验与安全路径。
- 进程后端首期只读，不提供启停；多主机批量和 Windows 服务未实现。
- 无 `journalctl` 的主机需要手动填写 `/var/log/` 日志文件；尚未自动发现应用日志路径。

## 结论

INF-01 首期完成：SSH 服务状态、进程/端口查询、journal/文件日志、动作预览与审批骨架、生产确认、审计和界面面板可用；构建、单测、D2 集成与真实窗口查询通过。真实服务启停需在 systemd 目标机补验。
