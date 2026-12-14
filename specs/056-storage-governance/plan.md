# 056 实施计划

## 分层

| 层 | 文件 | 内容 |
|---|---|---|
| 共享契约 | `src/shared/api.ts` | 扫描输入/报告、规则、候选、清理预览/结果、DesktopApi `storage` |
| 模型 | `src/main/services/storage-governance.model.ts` | 参数归一、路径校验、保留规则、find/inspect/清理输出解析、报告与脚本构建 |
| 服务 | `src/main/services/storage-governance.service.ts` | SSH 只读采集、清理预览与复用 044 执行、执行后复查、审计 |
| 控制器 | `src/main/controllers/storage.controller.ts` | `storage:scan`、`storage:prepareCleanup`、`storage:executeCleanup` |
| 入口 | `src/main/index.ts` | 注册控制器 |
| 桥接 | `src/preload/index.ts` | `api.storage.*` |
| Agent | `src/main/ai/mcp/tools.ts` | 只读 `ops_storage_scan`、写工具 `ops_storage_cleanup` |
| 界面 | `src/renderer/src/components/storage/StorageGovernanceView.tsx` | 扫描表单、结果、候选选择、预览确认、执行结果 |
| 导航 | `ui.store.ts`、`App.tsx`、`IconRail.tsx` | `storage` 视图与入口 |

## 关键决策

- **只读扫描，不落盘**：扫描报告只在内存生成；`du` / `find` 是固定模板，根目录经 `posixQuote` 转义，不接受任意命令。
- **三条有限规则**：过期日志、历史制品、大文件；阈值全部可调但模式固定，避免「自定义通配符 = 任意删除」。
- **受保护先于候选**：受保护前缀/文件名、`.opswharf`、`.ssh`、`.gnupg` 在任何规则之前排除；活跃窗口在规则之前排除，扫描与执行各检查一次。
- **失败与空数据分开**：命令失败、stderr、非零退出、输出截断分别记录；全部目录失败仍返回报告，结论明确「无法判断」。
- **清理复用 044**：预览阶段只做只读 inspect；执行阶段重新 `prepareScriptRun` + `executeScriptRun`，继承一次性预览、生产确认、审计与输出上限。清理脚本逐项 `rm -f -- <quoted>`，不递归、不展开通配符。
- **执行后复查**：同一批根目录与参数重新扫描；复查失败单独字段，不与删除结果混为成功。
- **scope 在服务入口裁剪**：Agent 调用先校验连接在作用域内，再连接目标机；范围外直接拒绝，不产生任何远程命令。

## 测试

- `storage-governance.model.test.ts`：参数归一与路径拒绝、受保护/活跃/规则判定、find 输出解析（NUL、软链接、截断）、候选排序与上限、报告结论、清理路径归属、inspect/清理输出解析、脚本转义。
- `storage-governance.service.test.ts`：依赖注入的远程命令采集、单目录失败/部分失败仍出报告、scope 拒绝、清理预览拒绝项、生产确认、一次性预览、执行逐项结果与复查、审计。
- `npm run typecheck`、`npm run build`、`npm test` 全量回归。
- 界面走查：连接与根目录输入、扫描、候选勾选、预览、生产确认、执行结果与复查摘要。
