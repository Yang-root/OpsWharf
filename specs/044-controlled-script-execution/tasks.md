# 044 任务拆分

> 每个任务 ≤ 1 天；完成标准必须可判定。

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 定义接口契约 | `shared/api.ts` 增加脚本定义、预览、运行摘要/详情、`ScriptRunEvent` 与 `scripts:*` 通道类型；`DesktopApi` 与 preload 类型同步；typecheck 通过 | 完成 |
| T2 | 脚本仓储与版本 | 新增 `models/script.repository.ts`：`scripts.json` 读写、保存时版本 +1、保留最近 5 版、计算 `contentHash`；单测覆盖新建/更新/删除/哈希变化 | 完成 |
| T3 | SSH 脚本执行器 | `ssh.connector.ts` 新增独立连接 + SFTP 上传 + `client.exec` 执行；参数逐项 POSIX 转义、`LC_ALL=C`、无 PTY；返回实时输出、退出码与截断标记；单测覆盖转义与路径 | 完成（真实 SSH 验收见 T10） |
| T4 | 输入与路径校验 | service 层校验：SSH 类型、解释器白名单、workdir 在 home 内、`..`/绝对路径/符号链接逃逸拒绝、脚本 ≤64 KB、超时 1s–10min；单测覆盖全部拒绝用例 | 完成（符号链接逃逸由远端 `realpath` 校验，真实环境验证见 T10） |
| T5 | 两阶段审批 | `scripts:prepare` 生成 60 秒 preview 与哈希；`scripts:execute` 复核有效期、哈希与生产连接名；拒绝/超时/无窗口不执行；单测覆盖过期、变更、生产确认 | 完成（审批弹层接入见 T8） |
| T6 | 运行历史与审计 | `script-runs.jsonl` 保留 500 条与输出尾部各 32 KB；每次执行追加审计（目标、版本哈希、审批、退出码、验证结果）；远端目录 finally 清理并记录 `cleanupWarning` | 完成 |
| T7 | IPC 与推送 | 新增 `controllers/script.controller.ts` 并注册到主进程；preload 暴露 `scripts:*`；运行事件经 `scripts:event` 推送；无非法参数旁路 | 完成 |
| T8 | Agent 工具 | 新增 `ops_ssh_run_script`，`kind=execute`；校验连接在 scope 内；审批详情展示脚本全文、目标、参数、超时；返回结果必含 `verifyStatus`；单测覆盖 scope 外拒绝与审批拒绝 | 完成（真实审批链路见 T10） |
| T9 | SSH 脚本界面 | SSH 工作区新增「脚本」页签：脚本库、编辑器、预览确认弹层、生产环境连接名确认、输出面板、取消、历史；手工走查 P1–P12 | 完成（手工走查并入 T10） |
| T10 | D2 真实验收 | 用 D2 SSH（`127.0.0.1:22022`）验证 echo、参数注入、workdir、超时、取消、输出截断、验证脚本、临时目录清理；产出 `test-report.md` | 完成（真机 P1–P9 通过；UI 人工走查与 Agent 真实会话未执行，见验收报告） |
| T11 | 回归与收尾 | typecheck / build / test 全绿；SSH 终端/SFTP/指标、009 审批、042 指纹与 TLS 不退化；更新开发计划状态并提交 | 完成（全量 574 passed / 6 skipped；typecheck、build 通过） |

## 依赖顺序

T1 → T2 / T3（并行开发）→ T4 → T5 → T6 → T7 → T8 / T9（可并行）→ T10 → T11。

## 注意

- 脚本执行必须使用**独立 SSH Client**，不复用用户终端会话，避免 PTY 输出混入脚本结果。
- 参数、脚本路径、解释器一律逐项转义；禁止把用户输入拼成一条 `bash -c "..."`
- `prepare` 只返回预览，不写远程文件；上传发生在 `execute` 且审批已通过之后。
- 哈希覆盖解释器、内容、参数、workdir、超时；保存脚本后任何变更都必须重新审批。
- 取消/超时按进程组终止；无法确认时保持 `timedout` / `cancelled`，不得记录为成功。
- 脚本内容不进审计与模型上下文；历史只存输出尾部，且按现有脱敏规则处理。
