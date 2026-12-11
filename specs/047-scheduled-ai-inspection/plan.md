# 047 实施计划

## 1. 模块划分

| 模块 | 文件 | 职责 |
|---|---|---|
| 巡检模板 | `services/inspection-templates.ts` | 新增 `ssh-docker-health`，声明 `supportsFault` 能力 |
| 巡检执行 | `services/inspection.service.ts` | docker 分支：SSH 只读 `docker ps -a`，映射容器健康；Markdown 导出容器表格 |
| 异常识别 | `services/inspection-analysis.ts`（新） | 确定性异常识别、提示词构造与裁剪、AI 响应解析 |
| 后台 AI | `ai/engine.ts` | 新增 `analyze()`：独立无工具会话、收集文本、超时取消、拒绝权限请求 |
| 转事件 | `services/inspection-fault.ts`（新） | 去重 / 冷却 / 上限后调用 046 `createFaultEvent`、`diagnoseFaultEvent`、`autoRecoverFaultEvent` |
| 任务编排 | `services/scheduler.service.ts` | 运行后调用分析 / 转事件，写入运行记录 |
| 任务模型 | `services/scheduled-task.model.ts`、`models/scheduled-task.repository.ts` | 新字段归一化、默认值、运行记录清洗 |
| 契约 | `shared/api.ts` | 新类型与可选字段；`FaultEventSource` 增加 `inspection` |
| 界面 | `InspectionView`、`ScheduledTaskDialog`、`ScheduledView`、`FaultView` | 容器表格、两个开关、分析与事件展示、来源标签 |
| Agent | `ai/mcp/tools.ts` | `ops_task_history` 返回分析与转事件摘要 |

## 2. 数据流与顺序

1. `executeRun` 先复用 020 的 `runInspectionWithRetry` 得到报告。
2. `aiAnalysis=true` 且报告存在 → `analyzeScheduledRun`：
   - `detectInspectionAnomalies(report)` 得到确定性异常；
   - 调用 `aiEngine.analyze(prompt)`；不可用 / 失败映射为 `unavailable` / `failed`；
   - 解析 JSON；解析失败降级。
3. `autoFault=true` 且模板 `supportsFault` → `handleInspectionFaults({ report, taskName })`：只取 `kind='container-health'` 的异常，逐容器去重 / 冷却 / 限量后建事件。
4. 组装 `ScheduledRunRecord`（含 `analysis`、`faults`）→ 写历史 → 广播 → 021 告警评估保持原顺序。
5. 分析与转事件异常均兜底，不影响运行状态与历史写入。

## 3. 关键设计决策

| 决策 | 结论 | 理由 |
|---|---|---|
| 事件来源 | 新增 `inspection` | 与手动 / 观察 / 部署区分，便于审计与筛选 |
| 转事件范围 | 仅容器健康巡检 | 046 事件契约与恢复动作都围绕容器；不扩事件模型，控制风险 |
| 触发依据 | 确定性规则 | 模型输出不参与执行判定，符合 AIO-01「规则去重优先」 |
| AI 会话 | 无 MCP、无审批、固定 90 秒 | 巡检数据可能含提示注入；分析不需要工具 |
| AI 不可用 | `unavailable` + 原因 | 不虚报分析成功，符合「采集失败显式标记」原则 |
| 去重 | 未结束事件 + 30 分钟冷却 | 与 046 事件去重一致，避免每轮巡检刷事件 |
| 单轮上限 | 5 个 | 防止大规模异常拖垮运行与事件文件 |

## 4. 兼容性

- 旧任务缺 `aiAnalysis` / `autoFault` → 读取默认 `false`。
- 旧运行记录缺 `analysis` / `faults` → 不展示对应区块。
- 旧巡检报告缺 `containers` → 渲染逻辑判空。
- `FaultEventSource` 扩展只是新增枚举值，046 既有判断不受影响。

## 5. 测试计划

### 单元测试

| 文件 | 覆盖 |
|---|---|
| `inspection-analysis.test.ts` | 异常识别（连接失败、unhealthy、exited、dead、restarting、healthy 不报）；提示词包含关键字段并截断；JSON 解析（代码块包裹、非法 JSON 降级、字段越界裁剪） |
| `inspection-fault.test.ts` | 注入 mock 的 046 服务：正常建立、未结束事件跳过、冷却跳过、单轮上限、错误记录继续 |
| `scheduled-task.model.test.ts` | `aiAnalysis` / `autoFault` 归一化与默认值 |

### 构建与回归

- `npm run build`（tsc --noEmit + electron-vite）。
- `npx vitest run`（相关模块 + 既有 020/021/046 用例）。

### 集成验证

- 真机环境：Docker Desktop 4.100.1 引擎 + `p9-ssh`（docker:cli + openssh，挂载宿主 docker.sock，127.0.0.1:2222）+ 7 个固定 unhealthy 容器；宿主另有 13 个 exited 容器用于验证异常范围。
- 验证内容：容器健康巡检报告与 UI 表格、单轮 5 个事件上限、未结束事件去重、30 分钟冷却（人工置 stopped 后复跑）、事件证据采集。
- AI 分析使用真实 `deepseek-flash` 调用；不可用路径由单测覆盖。

## 6. 实施顺序

1. 契约与模型（api / 任务模型 / 仓库）。
2. 巡检模板与执行（docker 分支 + 导出）。
3. 异常识别与 AI 提示词 / 解析。
4. AI 引擎后台分析会话。
5. 转故障事件模块。
6. 调度编排接入。
7. 界面与 Agent 摘要。
8. 单测、构建、文档与验收记录。
