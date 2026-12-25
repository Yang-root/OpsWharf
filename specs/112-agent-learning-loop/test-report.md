# 112 持续学习与经验沉淀验收报告

2026-12-21 · Windows 桌面直连模式 · 本地验收通过

## 结果

| 检查 | 实测 |
|---|---|
| TypeScript、Electron Vite 隔离构建 | 通过 |
| 全量非集成 Vitest | 196 个文件、1,709 项通过 |
| 112 专项 | 11 个文件、153 项通过，含 23 项新增学习测试。与全量回归重叠 |
| 隔离桌面 | 真实 IPC 与临时 SQLite 样本，点赞、提交审核、独立评测、人工发布、检索命中、撤回、删除通过 |
| 其他 16 组冒烟 | 110、111、K8s 图谱及计划、项目发布、SSH、Docker、导航、任务进度、编排、巡检计划、告警追踪、故障分析、飞书、部署预览和图形 SFTP 均通过 |
| SQLite 独立快照专项 | 5 项通过，包含新增的硬链接拒绝用例 |

## 实现与负向场景

- [规格与使用说明](spec.md)列出学习类型、审核状态、反馈权重、作用域及清理规则。没有新增 MCP 写工具，审核与发布在本地桌面完成。
- 使用真实任务服务和临时 SQLite 验证任务收口、成功与失败案例、无授权和纯对话、敏感字段与注入、知识版本冲突、驳回、撤回、删除、过期、目标修订变化、纠正与置信度、检索复用及后续结果反馈。
- 只读手册由固定步骤及参数模板生成。验证未授权目标不可见、参数无效不申请审批、等待审批时撤回或取消任务不能执行。未运行远端命令。
- 回归中发现审批计划摘要可能被数字脱敏规则误判，仅允许与保存计划一致的摘要原样通过。普通知识检索在没有任务库时跳过学习存储，避免创建或占用额外 SQLite 文件。
- 一次旧快照测试将独立文件误判为同一文件。发现本机存在超出 JavaScript 安全整数范围的文件编号，改用 bigint 比较设备号和文件编号，仅在限制大小后将文件长度转换成数字。独立、同文件和硬链接场景均复验通过。

## 文件范围

以下路径相对于 `apps/desktop`。

- `src/shared/api.ts`、`src/shared/contracts/` 内 learning、agent-task、ai、desktop、knowledge 类型，`src/preload/index.ts` 与 `src/main/controllers/agent-task.controller.ts`。
- `src/main/models/` 内 agent-task、learning 仓储。持久化与原任务共用数据库和事务锁。
- `src/main/services/` 内 learning.model、learning.service、learning-loop.test、agent-task、knowledge.model、knowledge.service、runbook、docker、maintenance.snapshot 和对应快照测试。
- `src/main/ai/` 内 engine、task-scope、agent-task/runtime、agent-task/acp-outcome 和 mcp/tools/workflow.tools。
- `src/renderer/src/` 内 ui.store、AgentTaskProgress、KnowledgeBaseView、LearningPanel，以及 `scripts/smoke-learning-loop.cjs`。

## 复验命令

在 `apps/desktop` 使用 PowerShell。旧模块走查使用 build，修正快照文件编号后额外用 build-final 构建并重跑 112 专项、快照专项、类型检查和全量回归。

```powershell
$cache = Join-Path (Get-Location) 'node_modules/.cache/opswharf-112'
New-Item -ItemType Directory -Force $cache | Out-Null
npm.cmd run typecheck
& .\node_modules\.bin\vitest.cmd run maintenance.snapshot.test.ts
& .\node_modules\.bin\vitest.cmd run --exclude '**/*.integration.test.ts' --maxWorkers=3
& .\node_modules\.bin\electron-vite.cmd build --outDir "$cache/build"
node scripts/smoke-learning-loop.cjs "$cache/build"
foreach ($n in @('module-bridge-observability','module-bridge-automation','k8s-graph','project-release','k8s-plan','super-ssh-agent')) {
  node "scripts/smoke-$n.cjs" "$cache/build"
}
node scripts/smoke-deploy-docker.cjs
foreach ($n in @('navigation','agent-task-progress','workflow','inspection-plan','alert-trace','fault-analysis','feishu','deployment-preview','sftp-graphical')) {
  & .\node_modules\.bin\electron.cmd "scripts/smoke-$n.cjs" "$cache/build"
}
& .\node_modules\.bin\electron-vite.cmd build --outDir "$cache/build-final"
node scripts/smoke-learning-loop.cjs "$cache/build-final"
git -c core.safecrlf=false diff --check -- src scripts ../../docs/规格验收索引.md ../../docs/架构调整方案.md
```

## 全自动学习调整验收（2026-12-24）

按产品反馈调整为默认全自动学习，保留人工管理入口与关闭开关后的人工审核兼容路径：

- 任务收口后由主进程自动提交校验与离线评测，通过即生效，无需人工点击“提交审核”“离线评测”“审核并发布”。只读成功经验自动进入同范围知识检索与只读手册列表；失败、部分执行和接管生成的风险提示自动生效，只作提醒，不改变安全规则、权限与审批。
- 含写入步骤的成功案例仅留存草稿，不自动推荐；取消、无证据、纯聊天、缺少单一环境目标、同名冲突或校验未通过的案例保留草稿。人工编辑、纠正后自动重新校验，验证有效自动恢复生效，标记无效立即撤回。
- 知识库“任务复盘”新增默认开启的“自动学习”开关；关闭后保留原人工提交审核、离线评测、审核并发布和驳回流程。应用启动时后台处理存量符合条件的草稿。新增 `learning:setAuto` IPC 与 `autoEnabled` 概览字段，Agent 不获得审核、发布或开关工具。
- 生效经验的 `reviewedBy` 显示“自动学习”；知识维护者同步显示审核来源，记忆检索上下文改为“可参考的经验”提示，范围、版本与审批校验不变。

验证结果：

| 检查 | 实测 |
|---|---|
| `npm run typecheck` | 通过 |
| 全量非集成 Vitest（`--exclude '**/*.integration.test.ts' --maxWorkers=3`） | 207 个文件、1,954 项通过 |
| `learning-loop.test.ts` | 31 项通过：新增 8 项全自动学习用例，原 23 项手动审核回归在关闭自动学习下保留 |
| `agent-task.service.test.ts`、`knowledge.service.test.ts` 等相关测试 | 通过（74 项，含学习、任务、知识） |
| 隔离构建与 `node scripts/smoke-learning-loop.cjs <cache>/build` | 11 个专项文件 169 项通过；桌面输出 `PASS 112 auto learning, feedback, scoped search, withdrawal, deletion`，未点击审核按钮，存量草稿自动生效并命中检索，点赞、撤回、删除通过 |

改动范围：`src/shared/contracts/learning.ts`、`desktop.ts`、`preload/index.ts`、`main/models/learning.repository.ts`、`main/services/learning.service.ts`、`learning.model.ts`、`learning-loop.test.ts`、`main/controllers/agent-task.controller.ts`、`main/services/agent-task.service.ts`、`renderer/.../LearningPanel.tsx`、`scripts/smoke-learning-loop.cjs`。

未覆盖项：未运行 `*.integration.test.ts`，没有接入真实模型或生产主机；真实任务长期自动复用效果仍待联调。自动学习仍执行原目标修订、同名冲突、安全边界与离线步骤回放校验，校验失败的草稿不会自动重试；历史草稿只在应用启动或开启自动学习时处理一次。

## 未覆盖项与使用

未运行 `*.integration.test.ts`，没有接入真实模型或生产主机。真实任务长期复用效果、真实主机批准后执行只读手册仍待联调。指标根据本机保留记录统计。离线评测只能验证检索、参数和已记录的步骤结果，不能证明真实故障已解决。

退出旧开发实例，在 `apps/desktop` 运行 `npm.cmd run dev`。新 Agent 任务结束后系统自动复盘、校验并按规则生效，无需手动提交审核或发布；任务进度卡片不展示复盘入口，需要管理时从“知识库 → 任务复盘”进入，可查看来源、置信度和留存原因，进行纠错、点赞、撤回或删除。“自动学习”开关默认开启，关闭后恢复人工提交审核与发布流程。
