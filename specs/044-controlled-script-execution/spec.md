# 044 受控脚本执行

> 状态：待评审　　spec 编号：044　　对应待办：BASE-03、BASE-04、BASE-05、BASE-06、INF-05、INF-01（最小）
> 关联：[待开发功能清单](../../docs/运维Agent待开发功能清单.md)（阶段 A）、[042 连接安全](../042-connection-security/spec.md)、[009 写操作与审批](../009-write-ops/spec.md)

## 背景与目标

当前 SSH 通道只有三种能力：人工在 xterm 终端里逐条输入、固定模板的指标/日志采集、以及经审批的 SFTP 文本写入。Agent 无法执行脚本，用户也无法把一段脚本作为可复用、可审计的操作保存下来。

导致三个缺口：

- **无法复用**：临时命令只能手敲或从聊天里复制，没有版本、没有参数、没有执行记录。
- **无法治理**：Agent 一旦被允许"执行命令"，就绕过了现有的资源范围、审批和审计；而现有 ACP 策略对 `execute` 类工具已是 `ask`。
- **无法验证**：命令退出码为 0 不代表目标达成，现有流程没有"执行后验证"的位置。

目标：在已有 SSH 连接上提供**受控脚本执行**闭环——定义脚本 → 预览并审批 → 执行并实时看输出 → 可选验证 → 留痕。首期限定应用在线、逐次人工确认，不宣称无人值守或自动修复。

## 首期决策

| 决策点 | 结论 |
|---|---|
| 目标系统 | 首期仅 Linux/POSIX；解释器白名单 `bash` / `sh` / `python3`；Windows 目标后续评估 |
| 测试环境 | D2 SSH 容器（`127.0.0.1:22022`，用户 `ops`）；验收以 bash/sh 为主，python3 视镜像可用性 |
| 工作目录 | 远程 home 内；用户只能填相对 home 的子目录，空表示 home；越界与符号链接逃逸拒绝 |
| 验证方式 | 可选「验证脚本」，复用同一执行通道与审批，独立超时；结果单列为 `passed/failed/skipped` |
| 审批粒度 | 每次执行单独审批；绑定脚本版本哈希、目标、解释器、参数、工作目录与超时；任一变化需重新预览审批 |

## 范围

**做**

- 脚本库：新建 / 编辑 / 删除 / 列表；保存版本号与内容哈希，保留最近 5 个版本。
- 执行：上传脚本到远程受管目录 → 执行 → 实时 stdout/stderr → 退出码、耗时、截断标记。
- 可选验证脚本：主脚本成功后执行，独立超时与结果状态；不自动回滚、不自动重试。
- 两阶段审批：`prepare` 生成预览与哈希，`execute` 校验未过期、未变更后执行。本地界面与 Agent 工具都走同一流程。
- 超时与取消：默认 60 秒、上限 10 分钟；超时/取消时尽力终止远端进程组，状态不冒充成功。
- 资源范围：Agent 工具只能使用当前任务 scope 内的 SSH 连接；范围外直接拒绝。
- 审计与历史：每次执行写审计，历史保留运行摘要与输出尾部；远端临时脚本目录执行后清理。
- 生产环境二次确认：复用 009 的规则，需要输入连接名确认。

**不做**

- 不做 Docker / Kubernetes / MinIO 部署编排（045 及后续）。
- 不做后台常驻执行、应用退出后继续运行、预授权自动修复（BASE-07 / HEAL-03）。
- 不做自定义环境变量与交互式 stdin；首期固定 `LC_ALL=C`、非交互。
- 不做 Windows PowerShell / cmd 目标，不做脚本市场、远程版本库同步。
- 不做自动回滚；验证失败只报告，不执行恢复步骤。
- 不改变 SSH 终端本身的能力边界：终端仍可人工执行任意命令，本 spec 治理对象是"可保存、可复用的脚本通道"与 Agent 发起。

## 用户故事

1. 作为运维，我把"磁盘与日志检查"保存成脚本，选择测试主机执行；执行前看到完整内容、目标环境、解释器、参数和超时，确认后实时看到输出与退出码。
2. 作为值班人，Agent 建议运行一段排查脚本；审批弹层展示脚本全文与哈希，我可以在生产环境要求输入连接名后才执行。
3. 作为负责人，我在执行后看到"脚本成功但验证失败"，工具不会把它标成"已修复"；历史里能查到谁在何时对哪台主机执行了哪个版本。
4. 作为安全审查者，我能确认：参数不会被拼进 shell、工作目录不能越出 home、输出与审计不含凭据、超时和取消不会留下"以为停了"的假象。

## 界面与交互

SSH 工作区新增「脚本」页签（与终端、目录并列）：

| 区域 | 内容 |
|---|---|
| 左栏脚本库 | 列表、搜索、新建、删除；显示解释器与最近更新时间 |
| 编辑器 | 脚本内容、解释器下拉、参数（每行一个）、相对工作目录、超时；保存与另存版本 |
| 运行栏 | 目标连接（默认当前 SSH 连接）、「预览并运行」 |
| 输出面板 | stdout/stderr 分色、退出码、耗时、截断提示、取消按钮 |
| 历史 | 最近运行摘要，可展开查看输出尾部、审批人、验证结果 |

交互要求：

- 「预览并运行」先展示确认弹层：目标连接与环境、脚本全文、内容哈希前 12 位、解释器、参数、工作目录、超时、验证脚本；确认后才执行。
- 生产环境（`env=prod`）必须输入连接名才能确认；取消或输入不符不发请求。
- 执行中可取消；取消后按钮变为「已取消」并保留已产生输出，不显示"成功"。
- 脚本保存后若在另一处被修改，执行时提示「脚本已变更，请重新预览」，不静默执行新内容。
- 验证失败时顶部状态为「执行成功 · 验证失败」，颜色按失败处理。

## 接口契约

`shared/api.ts`：

```ts
export type ScriptInterpreter = 'bash' | 'sh' | 'python3'
export type ScriptRunStatus = 'running' | 'succeeded' | 'failed' | 'timedout' | 'cancelled'
export type ScriptVerifyStatus = 'skipped' | 'passed' | 'failed'

export interface ScriptDefinition {
  id: string
  name: string
  connectionId: string
  interpreter: ScriptInterpreter
  content: string
  /** 逐个参数传递，不拼接 shell 字符串 */
  args: string[]
  /** 相对远程 home 的子目录；空字符串表示 home */
  workdir: string
  timeoutMs: number
  version: number
  /** sha256(interpreter + content + args + workdir + timeoutMs) */
  contentHash: string
  createdAt: string
  updatedAt: string
}

export interface ScriptInput {
  id?: string
  name: string
  connectionId: string
  interpreter: ScriptInterpreter
  content: string
  args: string[]
  workdir: string
  timeoutMs: number
}

export interface ScriptVerifyInput {
  interpreter: ScriptInterpreter
  content: string
  timeoutMs: number
}

export interface ScriptRunPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  scriptName: string
  interpreter: ScriptInterpreter
  content: string
  args: string[]
  workdir: string
  timeoutMs: number
  contentHash: string
  verify?: ScriptVerifyInput
}

export interface ScriptRunSummary {
  id: string
  scriptId: string | null
  scriptName: string
  connectionId: string
  connectionName: string
  env: Environment
  interpreter: ScriptInterpreter
  contentHash: string
  status: ScriptRunStatus
  exitCode: number | null
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  outputTruncated: boolean
  verifyStatus: ScriptVerifyStatus
  approvalId: string | null
  /** 'ui' | 'agent'；记录发起来源 */
  origin: 'ui' | 'agent'
}

export interface ScriptRunDetail extends ScriptRunSummary {
  stdout: string
  stderr: string
  verifyOutput: string
}

export interface ScriptRunEvent {
  runId: string
  type: 'output' | 'update'
  stream?: 'stdout' | 'stderr' | 'verify'
  chunk?: string
  status?: ScriptRunStatus
  exitCode?: number | null
}
```

新增 IPC（`scripts:*`）：

```ts
'scripts:list'    : () => Promise<ScriptDefinition[]>
'scripts:save'    : (input: ScriptInput) => Promise<ScriptDefinition>
'scripts:remove'  : (id: string) => Promise<void>
'scripts:prepare' : (input: { scriptId?: string; definition?: ScriptInput; verify?: ScriptVerifyInput; origin: 'ui' | 'agent' }) => Promise<ScriptRunPreview>
'scripts:execute' : (input: { previewId: string; approvalId?: string; confirmedProd?: boolean }) => Promise<{ runId: string }>
'scripts:cancel'  : (runId: string) => Promise<void>
'scripts:runs'    : (input?: { connectionId?: string; limit?: number }) => Promise<ScriptRunSummary[]>
'scripts:runDetail': (runId: string) => Promise<ScriptRunDetail>
```

推送事件复用现有窗口事件通道，新增 `scripts:event`（`ScriptRunEvent`）。

Agent 工具：

```ts
ops_ssh_run_script
input: {
  connectionId: string
  scriptId?: string
  /** 与 scriptId 二选一；供 Agent 草拟新脚本 */
  content?: string
  interpreter?: 'bash' | 'sh' | 'python3'
  args?: string[]
  workdir?: string
  timeoutMs?: number
  verify?: { interpreter: ScriptInterpreter; content: string; timeoutMs: number }
}
```

工具 `kind = 'execute'`，强制进入 `ask`；工具内部先生成 preview，再由现有 ACP 审批弹层确认，审批通过才执行。无窗口、会话失效或审批超时一律拒绝。

## 执行链路

```text
脚本库 / Agent 草拟
      ↓
校验：连接是 SSH、在 scope 内、解释器白名单、workdir 在 home 内、大小/超时上限
      ↓
prepare：生成 preview（哈希 + 60 秒有效期，不落脚本内容）
      ↓
UI 确认 / ACP 审批（生产环境需输入连接名）
      ↓
execute：复核哈希与有效期 → SFTP 上传受管目录 → exec 通道执行
      ↓
实时输出（上限内转发）→ 退出码 / 超时 / 取消
      ↓
可选验证脚本 → 结果状态
      ↓
审计 + 历史；finally 清理远端临时目录
```

## 数据模型

| 文件（userData） | 内容 | 上限 |
|---|---|---|
| `scripts.json` | 脚本定义与最近 5 个版本 | 100 个脚本；单脚本 64 KB |
| `script-runs.jsonl` | 运行摘要 + stdout/stderr 尾部各 32 KB | 500 条，超出滚动删除最旧 |

约束：

- 远程临时目录：`<home>/.opswharf/runs/<runId>/`，权限 0700；脚本文件名由服务端生成，不使用用户输入。
- 参数不做 shell 拼接：执行命令为 `cd <workdir> && exec <interpreter> <scriptPath> <args...>`，每个参数按 POSIX 单引号转义；解释器与脚本路径同样转义。
- 不使用 PTY；不读取 stdin；固定 `LC_ALL=C`。
- `contentHash` 覆盖解释器、脚本内容、参数、工作目录与超时；任一变化都使旧 preview 失效。
- 凭据、连接密码与私钥不进入脚本、审批详情、审计或运行历史。

## 权限与安全

- **Fail closed**：未审批、审批超时、无窗口、preview 过期、哈希不一致、workdir 越界、解释器不在白名单——一律不执行。
- Agent 工具执行前再次校验连接仍存在且在当前 scope 内；scope 外返回拒绝原因给模型，不落任何执行。
- 生产环境 `env=prod` 必须输入连接名确认；`requiresProdConfirm` 复用 009。
- 输出上限：stdout + stderr 合计转发 256 KB，超出后丢弃并标记 `outputTruncated`，进程继续到退出；内存不随输出增长。
- 超时：默认 60 秒，范围 1 秒–10 分钟。超时先 `kill -TERM -<pgid>`，2 秒后 `kill -KILL`；仍无法确认时状态为 `timedout`，文案注明"远端进程可能仍在运行"。
- 取消路径同上，状态为 `cancelled`；取消不承诺已执行的远端副作用被撤销。
- 远端清理失败不改变执行结果，但要在历史中记录 `cleanupWarning`（可为空）。
- 验证失败不得标记为成功；Agent 工具返回结果必须包含 `verifyStatus`，提示词不得把"退出码 0"等同于"目标达成"。

## 验收标准

**正向**

| 编号 | 场景 | 预期 |
|---|---|---|
| P1 | 保存脚本并重新打开 | 内容、解释器、参数、workdir、超时与版本号正确 |
| P2 | D2 SSH 执行 `echo` 脚本 | 实时输出、退出码 0、耗时合理、状态 `succeeded` |
| P3 | 参数包含空格、单引号、`$()` 与分号 | 作为字面量传入，不发生命令注入 |
| P4 | workdir 填 home 子目录 | 在子目录执行，`pwd` 输出正确 |
| P5 | 输出超过 256 KB | 截断标记为 true，界面不卡死，exit code 仍正确 |
| P6 | 执行 `sleep 30` 并设 2 秒超时 | 约 2 秒后 `timedout`，远端进程被终止 |
| P7 | 执行中点击取消 | 状态 `cancelled`，保留已产生输出 |
| P8 | 主脚本成功 + 验证脚本 `exit 0` / `exit 1` | 分别显示「验证通过」/「执行成功 · 验证失败」 |
| P9 | 历史与审计 | 每次执行有记录，含目标、脚本版本哈希、审批、退出码与验证结果 |
| P10 | Agent 调用 `ops_ssh_run_script` | 弹出审批并展示脚本全文；批准后执行，拒绝后不执行 |
| P11 | 生产连接执行 | 未输入连接名不能确认；输入正确后才执行 |
| P12 | 执行结束 | 远端 `<home>/.opswharf/runs/<runId>/` 已清理 |

**拒绝**

| 编号 | 场景 | 预期 |
|---|---|---|
| R1 | 连接不是 SSH | 拒绝并说明 |
| R2 | Agent 使用 scope 外连接 | 拒绝，模型收到原因，无执行记录 |
| R3 | 解释器不在白名单 | 保存与执行均拒绝 |
| R4 | workdir 为绝对路径、含 `..` 或符号链接指向 home 外 | 拒绝 |
| R5 | 脚本超过 64 KB 或超时超出范围 | 保存/执行前拒绝 |
| R6 | 未 prepare 直接 execute，或 preview 过期 | 拒绝 |
| R7 | prepare 后脚本被修改 | 哈希不一致，提示重新预览，不执行 |
| R8 | 审批拒绝 / 超时 / 无窗口 | 不执行，审计记录 denied |
| R9 | 生产环境未输入正确连接名 | 不执行 |
| R10 | 输出洪泛 | 内存有上限，超限截断并标记 |
| R11 | 取消/超时后远端未确认终止 | 状态不显示成功，文案提示可能仍在运行 |
| R12 | 脚本内容包含读取密钥、反弹 shell 等 | 审批可见完整内容；未批准不执行（不承诺静态拦截所有恶意脚本） |

**回归**

- SSH 终端、SFTP、主机指标、诊断剧本、批量指标不退化。
- 009 写操作审批、042 SSH 指纹与 TLS 用例不退化。
- `npm run typecheck` / `build` / `test` 全绿；D2 集成测试通过。

## 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 远端进程组终止依赖 `setsid/kill`，容器或受限 shell 可能不生效 | 超时后进程残留 | 执行时用 `setsid` 启动；终止失败明确标记，不宣称已停止 |
| SSH 终端本身可执行任意命令 | 脚本审批容易被理解为"比终端更安全" | 文档与界面明确：本通道治理的是复用、审批与留痕，不替代主机账号权限 |
| 脚本内容可能包含凭据 | 泄露到历史/模型 | 不把脚本内容写入审计；历史只存哈希与输出尾部；输出按现有脱敏规则处理 |
| 输出截断后退出码语义不完整 | 误判 | 截断只影响展示，不改变 exit code；界面同时显示截断标记 |
| python3 在目标机可能不存在 | 执行失败 | 错误原样返回并提示解释器不可用；验收以 bash/sh 为主 |

**待定**

1. 是否需要在脚本库中提供首批内置模板（磁盘、日志、服务状态）？建议 045 之后按真实场景补充，本 spec 不做。
2. 验证脚本是否允许由 Agent 自动生成？首期允许，但必须同样审批并展示全文。
3. 是否把脚本执行纳入定时任务？首期不做；定时任务仍只允许既有只读模板。
