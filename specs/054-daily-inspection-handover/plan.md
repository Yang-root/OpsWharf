# 054 实施计划

## 分层

| 层 | 文件 | 内容 |
|---|---|---|
| 共享契约 | `src/shared/api.ts` | 周期、来源状态、条目、统计、报告、导出输入输出 |
| 模型 | `src/main/services/handover.model.ts` | 周期归一、条目构建/去重、新增/持续/已恢复判定、整体结论、Markdown |
| 服务 | `src/main/services/handover.service.ts` | 四类来源采集（依赖注入）、scope 过滤、采集失败显式化、导出对话框 |
| 控制器 | `src/main/controllers/handover.controller.ts` | `handover:generate`、`handover:exportReport` |
| 入口 | `src/main/index.ts` | 注册控制器 |
| 桥接 | `src/preload/index.ts` | `api.handover.generate/exportReport` |
| Agent | `src/main/ai/mcp/tools.ts` | 只读工具 `ops_handover_report` |
| 界面 | `src/renderer/src/components/handover/HandoverView.tsx` | 结论、来源、对比、分区条目、导出 |
| 导航 | `ui.store.ts`、`App.tsx`、`IconRail.tsx` | `handover` 视图与入口 |

## 关键决策

- **只读聚合，不新建存储**：直接读取现有 JSON 与仓储；报告在内存生成，避免新增可被误用的写通道。周期对比用「当前窗口 vs 紧邻上一窗口」的原始数据完成，不依赖历史报告。
- **采集失败与空数据分开**：来源读取抛错 → `failed` + 错误摘要；读取成功但本周期无记录 → `empty`。`failed` 或全部为空时整体为 `incomplete`，从规则上杜绝「没采到 = 正常」。
- **稳定键对比**：巡检失败按连接、容器异常按连接+容器、告警按规则+目标聚合，才能在两个周期之间判断「持续」。故障事件与发布记录按 ID。
- **恢复只认成功证据**：上一周期巡检失败/异常，只有本周期同一连接出现成功巡检结果才标记「已恢复」；故障事件只认 `recovered` 终态；不根据「本次没出现」推断恢复。
- **待处理项去重有界**：新增/持续的严重项、未结束故障、未读告警、进行中观察、失败来源统一进入待处理，按稳定键去重并限制条数。
- **scope 在采集层裁剪**：Agent 调用时先过滤运行记录、异常、事件、通知与发布，再计算统计，避免「统计含范围外、明细不含」的不一致。
- **导出复用系统对话框**：与巡检报告一致，用户选择路径后才写入；渲染层不接触文件路径。

## 测试

- `handover.model.test.ts`：周期边界、新增/持续分类、恢复需成功证据、故障终态归类、告警聚合、整体结论（normal/attention/critical/incomplete）、空数据、Markdown 关键段落。
- `handover.service.test.ts`：依赖注入下四类来源采集、单源抛错仍产出报告并标记 failed、scope 过滤后统计一致、周期参数校验。
- `npm run typecheck`、`npm run build`、`npm test` 全量回归。
- 界面走查：生成报告、切换周期、查看来源失败提示、导出按钮与空状态。
