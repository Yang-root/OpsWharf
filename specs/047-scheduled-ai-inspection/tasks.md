# 047 任务拆分

> 每个任务完成后可独立验收；未通过验收不进入下一任务。

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 契约与模型 | `shared/api.ts` 增加容器健康、异常、分析与转事件类型及可选字段；`FaultEventSource` 增加 `inspection`；任务模型与仓库读写默认值、清洗运行记录 | 已完成 |
| T2 | 容器健康巡检模板 | `inspection-templates.ts` 新增 `ssh-docker-health` 并声明 `supportsFault`；`inspection.service.ts` 只读 `docker ps -a`；Markdown 导出容器表格 | 已完成 |
| T3 | 异常识别与分析模型 | 新增 `inspection-analysis.ts`：确定性异常、提示词裁剪、JSON 容错解析 | 已完成 |
| T4 | 后台 AI 分析会话 | `aiEngine.analyze()`：独立会话、无工具、收集文本、超时取消、权限请求拒绝；失败原因可读 | 已完成 |
| T5 | 异常转故障事件 | 新增 `inspection-fault.ts`：未结束去重、30 分钟冷却、单轮 5 个上限、错误兜底；复用 046 创建 / 诊断 / 自动恢复 | 已完成 |
| T6 | 调度编排 | `scheduler.service.ts` 运行后执行分析与转事件并写入记录；任务保存校验 `autoFault` 仅支持模板 | 已完成 |
| T7 | 界面与 Agent | 巡检容器表格；任务对话框两个开关；历史展示分析与事件；故障来源「巡检」；`ops_task_history` 返回摘要 | 已完成 |
| T8 | 测试与文档 | 新增 / 更新单测；`npm run build` 与 `npx vitest run` 通过；更新开发计划与 test-report（AI 与 Docker 真机项如实标注未执行） | 已完成 |

## 依赖顺序

T1 → T2 / T3 / T4（T3、T4 可并行）→ T5 → T6 → T7 → T8。

## 注意

- AI 输出只用于展示，不参与事件建立与恢复判定。
- AI 会话不挂载任何 MCP server，权限请求一律拒绝。
- 转事件仅处理容器健康巡检；数据库 / Redis 异常仍走 021 告警与 AI 摘要。
- 不新增 IPC 通道；沿用 `scheduled:*`。
- 冷却、去重与次数上限沿用 046 语义，不重复实现恢复逻辑。
- 不虚报验收：Docker 与 AI 引擎在本机不可用时如实记录。
