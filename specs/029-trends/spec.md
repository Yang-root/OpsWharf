# 029 趋势可视化（P5.5.3）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> P5.5「多模态与可视化」第三批：定时任务运行与告警趋势。前两批为 027 图表增强、028 仪表盘。

## 1. 背景与目标

定时任务运行记录（最多 200 条）与告警通知（最多 200 条）已在主进程落盘，但界面只能逐条查看，无法快速判断近期稳定性与告警走势。

本增量新增独立「趋势」视图：

1. 按天统计任务运行结果：成功 / 部分失败 / 失败 / 跳过，展示近 7 / 14 / 30 天趋势。
2. 按天统计告警通知：警告 / 严重，展示同范围趋势。
3. 汇总运行总数、成功率、失败数、告警数、未读数。
4. 手动刷新；范围选择记入 `localStorage`。

### 不做

* 不做自定义时间区间、按任务 / 规则筛选、小时级粒度。
* 不做任务耗时、告警规则的长期存储；仍受现有 200 条上限约束。
* 不做趋势导出、告警预测或异常检测。
* 不新增写能力，不引入新 IPC；仅调用现有 `scheduled.runs` 与 `alerts.notifications` 只读接口。

## 2. 数据模型（`renderer/src/lib/trend-data.ts`）

```ts
export type TrendDays = 7 | 14 | 30

export interface TrendSeries {
  key: string
  label: string
  /** 与 labels 等长，按天计数 */
  values: number[]
}

export interface RunTrend {
  labels: string[]
  series: TrendSeries[]
  total: number
  success: number
  failed: number
  skipped: number
  /** 成功数 / 总数，0–100，保留 1 位小数 */
  successRate: number
}

export interface AlertTrend {
  labels: string[]
  series: TrendSeries[]
  total: number
  warning: number
  critical: number
}
```

规则：

| 规则 | 说明 |
|---|---|
| 分桶 | 以本地时区按自然日分桶，范围为「今天及之前 N-1 天」 |
| 标签 | `M/D`，最旧在左、今天在右 |
| 运行状态 | `success / partial / failed / skipped`，顺序固定 |
| 告警级别 | `warning / critical`，顺序固定 |
| 过滤 | `startedAt` / `createdAt` 无法解析或超出范围时忽略 |
| 统计 | 失败数 = partial + failed；成功率 = success / total |
| 空数据 | 返回完整 labels 与全 0 序列，由视图显示空状态 |

`buildTrendLabels(days, now)`、`buildRunTrend(runs, days, now)`、`buildAlertTrend(notifications, days, now)` 为纯函数，`now` 可注入便于测试。

## 3. 渲染（`components/trends/TrendChart.tsx`）

轻量 SVG 多折线图，不依赖 `ResultChart`，以适配 30 天标签密度：

* 固定 `viewBox`（640×260），宽度 100% 等比缩放。
* X 轴最多显示 7 个日期标签（等距抽样），避免拥挤。
* Y 轴 4 条网格线，从 0 到「好看」的最大值；计数为整数。
* 每条序列固定颜色：成功 / 警告绿色、部分失败橙色、失败 / 严重红色、跳过灰色；图例固定顺序。
* 点数 ≤ 14 时绘制圆点；每个点带 `<title>` 提示「日期 · 序列：数值」。
* 空数据由父视图处理，组件只负责有数据的绘制。

## 4. 视图（`components/trends/TrendsView.tsx`）

* 页头：标题「趋势」、说明、范围分段按钮（7 天 / 14 天 / 30 天）、刷新按钮。
* 汇总卡片：运行总数、成功率、失败数、告警数（含严重数）、未读数。
* 两个面板：
  1. 任务运行趋势：状态多折线。
  2. 告警趋势：级别多折线。
* 加载：进入视图拉取两个接口；任一失败时保留另一份数据并展示错误。
* 空状态：对应面板显示「暂无运行记录 / 暂无告警通知」。
* 刷新：手动刷新全部；刷新时间显示在页头附近。

### 导航

* `AppView` 增加 `'trends'`。
* `IconRail` 在仪表盘下方新增「趋势」入口（`TrendingUp`）。
* `App.tsx` 渲染 `TrendsView`；命令面板新增「打开趋势」。

### 范围持久化

`localStorage` 键 `ops:trends-days:v1`，仅接受 7 / 14 / 30，非法值回退 7。

## 5. 测试与验证

* `trend-data.test.ts`：
  - 标签生成：7 / 14 / 30 天数量、首尾日期、跨月。
  - 运行趋势：状态分桶、partial + failed 计入失败、成功率、范围外与非法时间忽略。
  - 告警趋势：warning / critical 分桶、总数、范围过滤。
  - 全 0 序列保持固定顺序。
* 三项验证：`cd apps/desktop; npm run typecheck; npm test; npm run build`。
* 手工验收：P5.5.3-01 至 P5.5.3-06。

## 6. 验收用例

| 编号 | 用例 | 预期 |
|---|---|---|
| P5.5.3-01 | 打开趋势视图 | 汇总与两张趋势图正常显示 |
| P5.5.3-02 | 切换 7 / 14 / 30 天 | 标签与统计随之变化，刷新后保留 |
| P5.5.3-03 | 有成功 / 失败 / 跳过运行 | 折线与图例按状态正确分桶 |
| P5.5.3-04 | 有警告 / 严重告警 | 两条折线与严重数、未读数正确 |
| P5.5.3-05 | 无运行或无告警 | 对应面板显示空状态，另一面板不受影响 |
| P5.5.3-06 | 接口失败或记录超范围 | 显示错误或忽略超范围记录，不崩溃 |

## 7. 风险与取舍

| 风险 | 影响 | 应对 |
|---|---|---|
| 仅保留 200 条记录 | 长范围/高频任务趋势被截断 | 页头说明数据来源与上限；范围最小 7 天 |
| 按本地日分桶 | 跨时区查看时日期可能不同 | 与现有界面时间展示一致，均为本地时间 |
| 30 天标签密集 | 可读性下降 | 最多显示 7 个 X 标签，其余靠提示框 |
| 不订阅变更事件 | 新记录需手动刷新 | 页头提供刷新；进入视图自动拉取 |
