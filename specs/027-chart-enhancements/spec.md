# 027 图表能力增强（P5.5.1）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> P5.5「多模态与可视化」第一批：图表能力增强。P5.5.2 仪表盘、P5.5.3 趋势可视化另行立 spec。

## 1. 背景与目标

现有工作区图表支持 bar / line / pie，固定求和聚合、Top 60、无排序与多序列，难以表达平均值、最大值、Top N 对比和按维度拆分。Agent 的 `ops_render_chart` 也只能传三个基础字段。

本增量扩展图表配置与渲染，保持单序列行为向后兼容：

1. 新增 **area 面积图** 与 **scatter 散点图**。
2. 新增聚合方式：`sum / avg / max / min / count`。
3. 新增排序（原序 / 升序 / 降序）与 Top N（0 表示全部，1–50）。
4. 新增可选序列列：按第二维拆分为最多 4 条序列，图例与分组柱 / 多折线展示。
5. `ops_render_chart` 支持以上参数，AI 可直接生成更准确的图表。
6. 保持 PNG / SVG 导出、饼图折叠、60 点上限与现有调用方兼容。

### 不做

* 不做仪表盘与趋势图（P5.5.2 / P5.5.3）。
* 不做图片输入或视觉模型接入。
* 不做自定义配色、双 Y 轴、堆叠比例、缩放与联动。
* 不改变查询执行、只读守卫与工作区数据结构；图表仍基于已有 `QueryResult`。

## 2. 契约变更

```ts
// src/shared/api.ts
export type ChartType = 'bar' | 'line' | 'pie' | 'area' | 'scatter'
export type ChartAggregation = 'sum' | 'avg' | 'max' | 'min' | 'count'
export type ChartSort = 'none' | 'asc' | 'desc'

export interface ChartSpec {
  type: ChartType
  xColumn: string
  yColumn: string
  title: string
  /** 聚合方式，默认 sum；count 不依赖 yColumn */
  aggregation?: ChartAggregation
  /** 排序方式，默认 none（按结果出现顺序） */
  sort?: ChartSort
  /** 取前 N 个分类，0 / 未设置为全部，最大 50 */
  topN?: number
  /** 可选：按该列拆分多序列；饼图忽略 */
  seriesColumn?: string
}
```

* 所有新字段可选，旧 `ChartSpec` 仍合法。
* `aggregation` 缺失按 `sum`；`sort` 缺失按 `none`；`topN` 缺失按 0；`seriesColumn` 空字符串按未设置。

## 3. 数据模型（`chart-data.ts`）

```ts
export interface ChartPoint {
  label: string
  value: number
}

export interface ChartSeries {
  key: string
  points: ChartPoint[]
}

export interface ChartData {
  /** X 标签顺序（已排序 / 截断） */
  labels: string[]
  series: ChartSeries[]
  /** 单序列便捷视图，保持现有调用方兼容 */
  points: ChartPoint[]
  total: number
  truncated: boolean
  aggregation: ChartAggregation
  seriesColumn: string | null
}
```

### 规则

| 规则 | 说明 |
|---|---|
| 分组 | 按 `xColumn` 分组；`seriesColumn` 设置时再按该列拆序列（最多 4 个，按总量取前 4，其余归「其他」） |
| 聚合 | sum / avg / max / min 只统计可转数值的单元格；count 统计行数，忽略 yColumn |
| 空值 | 多序列缺失的 X 分组补 0；单序列同现有行为 |
| 排序 | 单序列按聚合值；多序列按各序列值之和；`none` 保持首次出现顺序 |
| Top N | 先排序再截取前 N；`topN=0` 不截取；最大 50 |
| 上限 | 单序列最多 60 点；多序列最多 12 个 X 标签 × 4 序列；超出置 `truncated` |
| 饼图 | 忽略 `seriesColumn`，使用单序列；负值按 0 处理（沿用现有折叠逻辑） |
| 散点图 | 按分类散点绘制（X 为标签顺序，Y 为聚合值），不做双数值轴 |
| 回退 | 列不存在或 yColumn 非数值时回退到可用数值列 / 首个分类列，并返回实际 spec |

`defaultChartSpec` / `resolveChartSpec` 补齐新字段默认值与非法值回退；`isChartIntent` 增加「面积图 / 散点图」。

## 4. 渲染（`ResultChart.tsx`）

* 类型按钮扩展为 5 个：柱状 / 折线 / 面积 / 散点 / 饼图；图标复用现有 lucide 图标（面积用 `LineChart`、散点用 `PieChart` 之外的可用图标，若图标不存在则用文字标签兜底）。
* 工具栏新增四个紧凑下拉（仅在有结果时显示）：
  1. 聚合：求和 / 平均 / 最大 / 最小 / 计数（默认求和）
  2. 序列：无 / 各候选列（分类列，排除 X 与 Y；饼图隐藏）
  3. 排序：原序 / 升序 / 降序
  4. Top：全部 / 5 / 10 / 20
* 多序列：
  * bar：同一标签下并排柱，柱宽按序列数收窄，图例显示序列名。
  * line / area：每条序列一条折线 / 半透明面积，颜色最多 5 色。
  * 图例换行，最多展示 5 项。
* 面积图：折线下方渐变填充，不堆叠。
* 散点图：圆点 + 可选细折线，提示框显示标签与值。
* 导出 PNG / SVG、折叠饼图、空状态与提示框逻辑保持现有行为。
* 维度/聚合切换后按 `resolveChartSpec` 重新计算，任一控件变更即回写 `ChartSpec`。

## 5. Agent 工具（`ops_render_chart`）

新增可选参数：

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `aggregation` | enum sum/avg/max/min/count | sum | 聚合方式 |
| `sort` | enum none/asc/desc | none | 排序 |
| `topN` | integer 0–50 | 0 | 取前 N，0 为全部 |
| `seriesColumn` | string | 无 | 多序列拆分列；饼图忽略 |

校验：

* `chartType` 白名单扩展为 5 种。
* `seriesColumn` 必须存在且不等于 `xColumn`；饼图传了序列列时忽略并在结果中注明。
* `count` 聚合允许 `yColumn` 为空；其他聚合仍要求数值列。
* 工具描述补充「平均值 / 最大值 / Top N / 多序列」使用场景。
* `publishWorkspace` 推送的 `ChartSpec` 带全部新字段，工作区直接呈现。

## 6. 实现要点

### 修改

* `src/shared/api.ts`：`ChartType`、`ChartAggregation`、`ChartSort`、`ChartSpec` 字段。
* `src/renderer/src/lib/chart-data.ts`：多序列聚合、排序、Top N、上限与回退；保留 `points` 兼容字段。
* `src/renderer/src/lib/chart-data.test.ts`：新增聚合 / 排序 / Top N / 多序列 / 截断 / 回退用例。
* `src/renderer/src/components/workspace/ResultChart.tsx`：五类图表、四个下拉、多序列绘制与图例、导出兼容。
* `src/renderer/src/components/workspace/SqlWorkspace.tsx`：若存在 spec 初始化 / 状态更新，补齐新字段默认值。
* `src/renderer/src/lib/ai-workspace.ts`、`src/renderer/src/stores/workspace.store.ts`：沿用 `ChartSpec`，不新增动作类型。
* `src/main/ai/mcp/tools.ts`：`ops_render_chart` 参数、校验、描述与返回。
* `specs/014-p5-roadmap/spec.md`、`docs/开发计划.md`：登记 P5.5.1 与后续批次。

## 7. 测试与验证

* `chart-data.test.ts`：
  - 五种聚合结果正确；非数值行跳过；count 忽略 y。
  - 升降序、Top N、`topN=0` 全部、超过 50 截断。
  - 多序列拆分、前 4 + 其他、缺失补 0、图例顺序。
  - 单序列 60 点 / 多序列 12 点上限与 `truncated`。
  - 列不存在、y 非数值、饼图忽略序列列的回退。
  - 旧 spec 缺新字段时按默认值工作。
* 三项验证：`cd apps/desktop; npm run typecheck; npm test; npm run build`。
* 手工验收：切换类型 / 聚合 / 序列 / 排序 / Top N，导出 PNG / SVG，Agent 生成多序列图。

## 8. 验收用例

| 编号 | 用例 | 预期 |
|---|---|---|
| P5.5-01 | 对「按天订单量」选择平均聚合 | 每天取平均值，纵轴数值随之变化 |
| P5.5-02 | 对「按地区销售额」Top 5 降序 | 只展示 5 个地区，按销售额降序 |
| P5.5-03 | 选择序列列为「渠道」 | 柱状图并排多序列，图例显示渠道名，最多 4+其他 |
| P5.5-04 | 切换到面积图 / 散点图 | 正确绘制，导出 PNG / SVG 不变 |
| P5.5-05 | 饼图选择序列列 | 忽略序列列，按单序列绘制并提示 |
| P5.5-06 | 旧图表 spec 打开 | 按 sum / 原序 / 全部正常渲染 |
| P5.5-07 | Agent 请求「按渠道对比近 7 天订单量」 | `ops_render_chart` 生成多序列折线，工作区打开 |
| P5.5-08 | 分类超过 60 / 多序列超过 12 | 截断并显示提示，不卡顿 |

## 9. 风险与取舍

| 风险 | 影响 | 应对 |
|---|---|---|
| 多序列缺失补 0 | 折线视觉下探 | 仅多序列、且图例与提示明确；后续可评估 null 点 |
| Top N 不合并其他 | 总量看起来变小 | 标题/提示保持原值聚合语义，必要时用户改用全部 |
| 散点为分类轴 | 非真正数值相关图 | 明确定位为分类散点，避免误解为相关性分析 |
| 图标库缺面积/散点图标 | 按钮不清晰 | 优先用现有图标 + 文字 tooltip，必要时用文字标签 |
| 旧调用方依赖单序列 `points` | 回归风险 | 保留 `points` 字段并保持默认 spec 行为不变 |
