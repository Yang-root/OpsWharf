# 044 受控脚本执行 验收报告

- 日期：2026-12-09
- 范围：SPEC-044 T1–T10（脚本库、两阶段审批、SSH 执行、历史审计、Agent 工具、SSH 脚本界面）
- 方式：单元测试 + D2 真实 SSH 服务层集成验收

## 结论

**通过。** D2 真机 9 个验收场景全部通过（9/9，19.1s）；044 相关单元测试 33 项通过；`typecheck` 与 `build` 通过。

## 环境

| 项 | 值 |
|---|---|
| 测试主机 | `127.0.0.1:22022`（Docker `d2-ssh`） |
| 账号 | `ops` / D2 测试密码 |
| 目标系统 | Linux（openssh 容器） |
| 应用数据 | 临时 userData，测试结束删除 |
| 运行方式 | `OPS_TEST_SSH=1` 下执行 `script.service.integration.test.ts`，真实 `ssh.connector`，仅替换连接解析与用户数据目录 |

## 真机验收结果

| 项 | 场景 | 结果 | 关键证据 |
|---|---|---|---|
| P1 | 保存脚本 → 预览 → 执行 → 历史/审计 | 通过 | 退出码 0；stdout 含 `OPSWHARF-T10-OK`；历史可查；审计含工具名但不含脚本内容；`cleanupWarning=null` |
| P2 | 参数注入防护 | 通过 | 4 个参数（含空格、`$(touch …)`、单引号、分号）原样输出；`/tmp/OPSWHARF-T10-INJECT-*` 未生成 |
| P3 | 工作目录与符号链接逃逸 | 通过 | `t10-workdir` 内 `pwd` 正确；`t10-link -> /tmp` 被执行器拒绝，提示“工作目录越出 home” |
| P4 | 超时 | 通过 | `sleep 30` + 1.5s 超时 → `timedout`，整体在 20s 内结束 |
| P5 | 运行中取消 | 通过 | `sleep 30` 启动后取消 → `cancelled` |
| P6 | 输出截断 | 通过 | 600KB 输出 → `outputTruncated=true`，详情 stdout ≤32KB |
| P7 | 验证脚本 | 通过 | 验证 `exit 0` → `verifyStatus=passed`；验证 `exit 1` → `failed` 且 `verifyOutput` 含标记 |
| P8 | 远端目录清理 | 通过 | 运行结束后远端 `~/.opswharf/runs/<runId>` 不存在 |
| P9 | 生产连接确认 | 通过 | 错误连接名被拒；正确连接名执行成功 |

## 自动验证

- `npm run typecheck`：通过
- `npm run build`：通过
- 044 单元测试：33 项通过
  - 脚本仓储 5、命令构造/转义 4、输入校验 6、审批服务 10、运行历史 3、Agent 工具 5
- D2 集成测试：9 项通过（`src/main/services/script.service.integration.test.ts`）

## T11 全量回归

- 全量测试：**574 passed / 6 skipped**（69 个测试文件通过，1 个 Mongo 集成文件因未配置 URI 跳过）
- 历史回归随全量通过：SSH 终端 / SFTP / 主机指标、009 写审批、042 指纹与 TLS、AI 治理与审计
- `npm run build`：主进程、preload、renderer 均构建通过

## 复现命令

```powershell
cd apps/desktop
$env:OPS_TEST_SSH='1'
$env:OPS_TEST_SSH_HOST='127.0.0.1'
$env:OPS_TEST_SSH_PORT='22022'
npx vitest run src/main/services/script.service.integration.test.ts
```

## 未覆盖与限制

| 项 | 说明 |
|---|---|
| UI 手工逐项走查 | SSH「脚本」页签已实现并通过构建，但未在真实窗口中逐项点击 P1–P12；本次以 service/IPC 链路真机验收为准 |
| Agent 真实会话审批 | 未在真实 AI 会话中触发 `ops_ssh_run_script`；工具单测覆盖 scope 外拒绝、审批拒绝、审批通过与保存脚本连接不一致 |
| python3 解释器 | 真机仅验收 `bash`；`sh`/`python3` 通过白名单与命令构造单测覆盖，未在 D2 实际执行 |
| 超时/取消的进程终止 | 采用 channel `signal('TERM')` + 关闭通道的尽力终止；不保证强杀整个进程组，个别忽略 TERM 的子进程可能残留 |
| 生产环境 | 通过合成 `env=prod` 的连接验证服务端校验；未在真实生产主机执行 |

## 验收项映射

- 仅执行 `bash`/`sh`/`python3`：输入校验 + 真机 bash
- 脚本内容、目标与哈希绑定：审批服务单测 + P9
- 工作目录限制：P3 + 校验单测
- 超时、输出上限、取消：P4/P5/P6
- 验证脚本：P7
- 历史与审计：P1 + 运行历史单测
- 远端清理：P8
- Agent 工具：T8 单测
- UI：T9 构建通过
