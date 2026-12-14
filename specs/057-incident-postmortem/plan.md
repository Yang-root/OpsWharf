# 057 实施计划

## 分层

| 层 | 文件 | 内容 |
|---|---|---|
| 共享契约 | `src/shared/api.ts` | 草稿、来源状态、证据引用、时间线、事实/假设/缺口、后续项、审核、知识条目、DesktopApi `postmortem` |
| 模型 | `src/main/services/postmortem.model.ts` | 输入/查询归一、窗口计算、来源状态、事实/假设/缺口分类、时间线合并、后续项规则、审核与版本 |
| 仓储 | `src/main/models/postmortem.repository.ts` | 草稿与知识条目读写、串行写入、数量上限、审核提交 |
| 服务 | `src/main/services/postmortem.service.ts` | 只读聚合（依赖注入）、草稿生成/替换、列表/详情、审核、知识条目查询、scope 裁剪 |
| 控制器 | `src/main/controllers/postmortem.controller.ts` | `postmortem:create`、`list`、`detail`、`review`、`knowledge` |
| 入口 | `src/main/index.ts` | 注册控制器 |
| 桥接 | `src/preload/index.ts` | `api.postmortem.*` |
| Agent | `src/main/ai/mcp/tools.ts` | 只读工具 `ops_postmortem_draft` |
| 界面 | `src/renderer/src/components/fault/PostmortemDialog.tsx` | 回看时长、生成、来源/时间线/事实假设缺口、后续项、审核与历史知识条目 |
| 入口 | `src/renderer/src/components/fault/FaultView.tsx` | 事件详情「复盘」按钮 |

## 关键决策

- **不生成根因**：只汇总已有证据与记录；推测统一进入假设，采集失败与未验证项统一进入缺口，避免把推断当事实。
- **同连接关联**：发布、通知、脚本运行、审计只按 `connectionId` 关联，不跨连接推断拓扑；文案使用「关联 / 可能相关」。
- **不复制敏感内容**：只读取摘要字段，统一裁剪 240 字符；不读取证据 `detail`、脚本输出、审计 `args`、通知 `message`。
- **失败显式化**：每个可选来源独立采集并记录 `failed` 与错误摘要；对应缺口写入草稿，结论摘要标注「不完整」。
- **草稿可替换、审核不可逆**：同一事件再次生成只替换 `draft` 状态草稿；审核后的记录作为历史保留。知识条目版本按事件递增，旧版本标记 `superseded`。
- **审核是唯一入库入口**：只有 `postmortem:review` 能创建知识条目；Agent 只读，不提供审核/写工具。
- **scope 前置**：Agent 工具先读事件并校验连接，范围外不读取发布、通知、脚本与审计。

## 测试

- `postmortem.model.test.ts`：输入与查询归一、窗口计算、来源状态与失败、事实/假设/缺口分类、时间线排序与上限、后续项规则与上限、审核校验、知识条目版本与 superseded、敏感字段不进入输出。
- `postmortem.service.test.ts`：依赖注入的只读聚合、单来源失败仍返回草稿、scope 拒绝、草稿替换、审核通过/驳回、重复审核、知识条目版本。
- `npm run typecheck`、`npm run build`、`npm test` 全量回归。
- 界面走查：故障页「复盘」入口、生成、来源/时间线/事实假设缺口、审核表单与知识条目列表。
