# 101 AI 写 SQL 防猜字段验收

2026-12-18 · [规格](spec.md) · [计划](plan.md) · [任务](tasks.md)

## 结论

代码、类型检查、隔离构建与全量非集成测试通过；当前构建的 `smoke-navigation` 在「上下文 7%」断言处失败，原因为并发修改中的渲染层 AI 面板/样式（`AiPanel.tsx`、`AiMessage.tsx`、`AgentThinkingSteps.tsx`、`AgentToolCalls.tsx`、`styles.css`），不属于本次 101 改动；改动前同源码构建的 `opswharf-099` 通过同一走查。

## 实现

- `copilot-schema.ts`
  - `pickHintedTables` 新增去表名前缀（`t_`/`tb_`/`tbl_`）核心名匹配，以及注释去后缀（表/信息/记录/数据/列表）核心词匹配；保留过短过滤。
  - `formatSchemaBlock` 在执行列明细前输出字段可用性：已加载字段的表、仅有表名的表、字段读取失败的表；明确要求先查询表结构、禁止按表名或常见框架猜字段，且不会被后文列明细截断丢失。
- `copilot-prompt.ts`
  - 新增「防猜字段规则（必须遵守）」段：写 SQL 前核对目标表字段明细；只有表名/读取失败/结构缺失时正文说明缺少字段，并在唯一 SQL 代码块中输出只读 `SHOW COLUMNS FROM 表名;`（或 `SHOW FULL COLUMNS FROM 表名;`）供应用执行核对；无法确定表名时先询问、不输出 SQL。
  - 当上下文已有 `Unknown column` / 字段不存在等错误时，追加要求按结构或 `SHOW COLUMNS` 核对后修正，禁止重复原 SQL 或换猜字段。
  - 无结构段兜底提示强化为不要臆造表名与字段，写 SQL 先核对/询问或输出 `SHOW COLUMNS`。
- `cross-module.ts`
  - 099 任务执行约定增加「SQL 字段核对」：Agent 只能使用结构或工具已返回的真实表名与字段；无字段明细先调用只读查询（如 `SHOW COLUMNS FROM 表名`），禁止按常见框架或表名猜测列名。
- 未改变 SQL 只读守卫（`SHOW` 已在允许列表）、审批、工具契约、IPC 与执行链路。

## 验证

在 `apps/desktop` 使用本地依赖，隔离构建输出为 `node_modules/.cache/opswharf-101/build`。

| 检查 | 结果 |
|---|---|
| npm run typecheck | 通过 |
| electron-vite build --outDir 隔离目录 | 通过 |
| npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3 | 175 个文件、1,416 项全部通过 |
| 定向 copilot-schema / copilot-prompt / cross-module 测试 | 32 项通过 |
| smoke-navigation（当前构建） | 失败于 `上下文 7%`，为并发渲染层 AI 面板改动导致；改动前构建 `opswharf-099` 同一走查通过 |

## 未覆盖与说明

- 未调用真实模型验证模型是否严格遵守新提示词；表命中与提示词规则由单元测试覆盖，服务端执行仍以真实数据库报错为准（本次用户 SQL 的 `Unknown column 'u.email'` 属于模型猜字段）。
- `SHOW COLUMNS FROM 表名` 为只读允许命令；若模型未输出 SQL（无法确定表名）则按规则先询问。
- 回退：还原 `copilot-schema.ts`、`copilot-prompt.ts`、`cross-module.ts` 三处及测试即可。
