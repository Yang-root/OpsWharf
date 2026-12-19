# 098 公共契约、Agent 工具与发布页面拆分验收

2026-12-18 · [规格](spec.md) · [计划](plan.md) · [任务](tasks.md)

## 结论

工作区通过。本轮仅调整代码边界与类型/工具聚合结构，保持产品行为、权限、IPC 与存储不变；未连接真实业务系统或模型，未执行干净提交、安装包和升级验收。

## 拆分结果

### 1. 共享契约兼容导出

- `shared/api.ts` 改为按领域 `export type *` 兼容入口，类型声明分到 `shared/contracts/` 下 26 个文件；运行期不加载任何服务。
- 任务引用 `shared/task-history.ts` 与进度统计 `shared/task-progress.ts` 保留。
- 对照拆分前 HEAD 的 `api.ts` 导出名：旧 445 个导出名全部保留（0 缺失）；新增导出仅为 091/092/094+ 后续已交付类型（如 `SshOpenRemoteFileInput`、`ActivitySummary` 等）。主进程、preload、renderer 使用相同类型，类型检查通过。

### 2. 分领域 Agent 工具工厂与注册检查

- 新增 `main/ai/mcp/tools/context.ts`（每会话工具上下文、审计/作用域/审批/记忆包装与 query artifacts）与 `helpers.ts`（原摘要与审批详情辅助原样迁出）。
- 新增 10 个领域工厂：database（16）、ssh（6）、docker（7）、workflow（5）、inspection（3）、diagnosis（2）、incident（7）、fault（4）、release（9）、knowledge（1），合计 60 个工具。
- 新增 `main/ai/mcp/registry.ts`：固定原 60 个工具顺序，使用 Map 聚合，重名直接抛出「工具名称重复」；对照预期清单检查缺失与未预期名称；`tools.ts` 保留 `createOpsTools`、`OpsToolOptions`、`AgentApprovalInput` 导出兼容，内部委托 registry。
- 工具名称、顺序、读写标记、description/inputSchema 哈希与拆分前快照一致；每个会话仅构建一次上下文，不产生双入口或重复注册。新增 `registry.test.ts` 覆盖重名、漏项、额外项、固定顺序、领域数量与唯一性。

### 3. 发布中心页面拆分

- `ReleaseCenterView.tsx` 从 121KB/约 2842 行缩至 33KB/999 行，保留当前选择、状态、数据加载、effect/轮询与全部 API 调用/action 编排（含共用预览 gate、一次提交、生产确认、晋升、回滚、冻结、Webhook、工单与批量发布）。
- 新增子组件：`ReleaseApplicationList.tsx`、`ReleasePlanForm.tsx`、`ReleasePreview.tsx`、`ReleaseRollback.tsx`、`ReleaseHistory.tsx`、`ReleaseObservation.tsx`、`ReleaseFreezePanel.tsx`、`ReleaseWebhookPanel.tsx`、`ReleaseTicketPanel.tsx`、`ReleaseBatchPanel.tsx` 与 `releaseUtils.ts`。
- 子组件使用类型化 props 和回调，不接触主进程连接器，不复制状态或新增请求时序；可见文案、按钮语义、class 与 data 属性尽量保持原样。

## 验证

在 `apps/desktop` 使用本地依赖，隔离构建输出为 `node_modules/.cache/opswharf-098/build`。

| 检查 | 结果 |
|---|---|
| npm run typecheck | 通过 |
| electron-vite build --outDir 隔离目录 | 通过 |
| vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3 | 173 个文件、1,401 项全部通过 |
| 定向 tool-contract.test.ts、registry.test.ts、task-progress.test.ts | 通过；工具契约快照未修改 |
| smoke-deployment-preview.cjs | 通过：两入口预览字段一致、编辑后旧预览提交 0 次、双击各提交 1 次、断连符合预期 |
| smoke-workflow.cjs | 通过：人工核对、关联发布、重试、续跑、取消与历史 |
| smoke-navigation.cjs | 通过：导航、记录定位、范围、窄屏与模拟 SSH（手册单源异常为预期注入） |

## 未覆盖与回退

- 冻结窗口、Webhook、工单、批量发布与观察徽标的独立界面交互未逐项自动化走查，由类型检查、主进程服务测试与发布预览走查覆盖。
- 三个边界可独立回退：契约恢复 `api.ts` 聚合与删除 `contracts/`；工具恢复 `tools.ts` 单文件并移除 registry/领域工厂；页面恢复原 `ReleaseCenterView.tsx` 并删除子组件。每次只保留一个注册与执行入口。
