# 055 实施计划

## 分层

| 层 | 文件 | 内容 |
|---|---|---|
| 共享契约 | `src/shared/api.ts` | 查询参数、优先级、关联故障/发布、原始通知、事件、来源状态、报告 |
| 模型 | `src/main/services/alert-correlation.model.ts` | 参数归一、窗口切分聚合、关联判定、优先级、影响文案、结论、排序与上限 |
| 服务 | `src/main/services/alert-correlation.service.ts` | 三类来源采集（依赖注入）、scope 过滤、单源失败显式化 |
| 控制器 | `src/main/controllers/alert.controller.ts` | `alerts:correlate` |
| 桥接 | `src/preload/index.ts` | `api.alerts.correlate` |
| Agent | `src/main/ai/mcp/tools.ts` | 只读工具 `ops_alert_correlation` |
| 界面 | `src/renderer/src/components/alerts/AlertCorrelationDialog.tsx` | 窗口/回看切换、结论、来源状态、事件卡片与原始告警展开 |
| 入口 | `AlertsView.tsx` | 头部「关联分析」按钮 |

## 关键决策

- **只读计算，不落盘**：直接读取现有通知、故障事件与发布记录；分析结果不写回任何存储，避免产生第二套告警状态。
- **聚合键只用规则与目标**：`ruleId + connectionId|templateId` 保证不同规则/连接不被合并；窗口切分让后续新告警另起事件，从规则上保证「不吞掉新的独立故障」。
- **原始通知完整保留**：事件携带每条通知的 id、时间、实际值与消息，降噪只做视图层聚合，不改变通知本身。
- **关联只做有限证据**：资源边界取「同一连接」，故障取时间重叠或未结束，发布只回看 2 小时；文案统一使用「关联 / 可能相关」，不推断因果。
- **优先级确定性**：P0–P3 由告警级别、重复次数与关联结果决定，纯函数实现，便于测试与复现。
- **失败与空数据分开**：通知读取失败 → 结论为无法判断；故障/发布读取失败 → 关联不完整；读取成功但无记录才是「无数据」。
- **scope 在采集层裁剪**：Agent 调用先过滤通知、故障与发布，再计算统计，避免统计含范围外内容。

## 测试

- `alert-correlation.model.test.ts`：参数归一与边界、同规则聚合、窗口切分、不同规则/连接不合并、故障与发布关联、优先级 P0–P3、独立事件、来源失败结论、事件上限与排序。
- `alert-correlation.service.test.ts`：依赖注入采集、单源抛错仍出报告、scope 过滤（含未绑定连接通知）、参数校验。
- `npm run typecheck`、`npm run build`、`npm test` 全量回归。
- 界面走查：打开分析面板、切换窗口与回看、确认事件卡片、来源失败提示与空状态。
