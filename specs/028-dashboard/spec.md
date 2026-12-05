# 028 仪表盘（P5.5.2）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> P5.5「多模态与可视化」第二批：图表收藏、仪表盘网格、刷新与持久化。P5.5.3 趋势可视化另行立 spec。

## 1. 背景与目标

图表能力（027）已支持面积 / 散点、聚合、排序、Top N 与多序列，但图表只能留在单个 SQL Tab 内，无法长期收藏、集中查看或定时刷新。

本增量新增全局仪表盘：

1. 在 SQL 结果图表工具栏新增「收藏到仪表盘」。
2. 左侧导航新增「仪表盘」独立视图，以响应式网格展示收藏的图表卡片。
3. 单卡 / 全部刷新；打开视图时自动刷新一次；支持 1 / 5 / 15 / 30 分钟自动刷新（默认关闭）。
4. 卡片支持重命名、上移 / 下移、删除。
5. 仪表盘与刷新间隔落盘，重启恢复。

### 不做

* 不做拖拽布局、卡片缩放、多仪表盘分组。
* 不做卡片内图表编辑（类型 / 聚合等回工作台调整后重新收藏）。
* 不做仪表盘导出 / PDF / 分享。
* 不做告警、任务趋势卡片（P5.5.3）。
* 不新增写能力：收藏与刷新仅接受单条只读 SQL，沿用 `assertReadOnlySql`，不经过也不绕过 009 审批。

## 2. 契约变更（`src/shared/api.ts`）

```ts
export interface DashboardWidget {
  id: string
  title: string
  connectionId: string
  connectionName: string
  /** 收藏时执行的单条只读 SQL */
  sql: string
  chart: ChartSpec
  createdAt: string
  updatedAt: string
}

export interface DashboardState {
  widgets: DashboardWidget[]
  /** 自动刷新间隔（秒）；0 表示关闭 */
  refreshIntervalSeconds: number
}

export interface DashboardWidgetInput {
  /** 传入时更新已有卡片 */
  id?: string
  /** 新建时可选；更新时省略表示保留原卡片标题 */
  title?: string
  connectionId: string
  sql: string
  chart: ChartSpec
}

export interface DashboardSaveResult {
  state: DashboardState
  widgetId: string
  created: boolean
}
```

`DesktopApi` 新增：

```ts
dashboard: {
  list: () => Promise<DashboardState>
  saveWidget: (input: DashboardWidgetInput) => Promise<DashboardSaveResult>
  removeWidget: (id: string) => Promise<DashboardState>
  reorderWidgets: (ids: string[]) => Promise<DashboardState>
  setRefreshInterval: (seconds: number) => Promise<DashboardState>
}
```

刷新不新增 IPC：渲染层复用 `window.api.query.run({ connectionId, sql })`，与工作区执行同一只读守卫。

## 3. 主进程

### 仓储（`models/dashboard.repository.ts`）

* 文件：`userData/dashboard.json`，结构 `{ version: 1, widgets, refreshIntervalSeconds }`。
* 使用 `json-file.ts` 原子写；串行队列避免并发覆盖。

### 模型（`services/dashboard.model.ts`）

* `MAX_DASHBOARD_WIDGETS = 12`；`MAX_DASHBOARD_SQL = 8000`；标题最多 60 字。
* 刷新间隔白名单：`0 / 60 / 300 / 900 / 1800`，非法值回退 `0`。
* `sanitizeChartSpec`：类型 / 聚合 / 排序白名单，`topN` 限制 0–50，`xColumn` 非空，`yColumn` 允许空字符串（按记录数）。
* `sanitizeWidget`：缺 `id` / `connectionId` / `sql` / `chart` 的条目丢弃；标题回退到图表标题或「Y 按 X」。
* `normalizeWidgetSql`：去首尾空白并压缩连续空白，用于重复收藏判定。
* `reorderByIds`：按给定 id 顺序重排，未知 id 丢弃，未出现的卡片追加到末尾。

### 服务（`services/dashboard.service.ts`）

* `listDashboard`：读取并清洗。
* `saveDashboardWidget`：
  * `assertReadOnlySql` 校验并取出去尾分号的单条语句；
  * 连接必须存在，`connectionName` 以主进程连接库为准；
  * 未传 `id` 时按 `connectionId + normalizeWidgetSql` 查重，命中则更新图表配置并保留原卡片标题，`created=false`；
  * 新建时标题取 `input.title || chart.title || 「Y 按 X」`；超过 12 个拒绝；
  * 写盘后返回完整 state、widgetId、created。
* `removeDashboardWidget` / `reorderDashboardWidgets` / `setDashboardRefreshInterval`：校验后写盘并返回 state。

### 控制器

`controllers/dashboard.controller.ts` 注册 `dashboard:list / saveWidget / removeWidget / reorderWidgets / setRefreshInterval`，在 `main/index.ts` 注册。

## 4. 渲染层

### 导航与视图

* `ui.store.ts` 的 `AppView` 增加 `'dashboard'`。
* `IconRail.tsx` 在工作台与巡检中心之间新增「仪表盘」入口（`LayoutGrid` 图标）。
* `App.tsx` 渲染 `DashboardView`；命令面板增加「打开仪表盘」。

### 仪表盘 store（`stores/dashboard.store.ts`）

* 状态：`widgets`、`refreshIntervalSeconds`、`loaded`、`loading`、`refreshingAll`、`error`、`notice`、`runtimes`。
* `runtime` 按卡片保存 `result / error / loading / refreshedAt`，仅本次会话有效，不落盘。
* `load()`：拉取配置；打开视图后对尚无结果的卡片自动刷新一次。
* `refreshWidget(id)`：调用 `query.run`，成功保存 `QueryResult` 与刷新时间，失败只标记该卡片。
* `refreshAll()`：串行刷新全部卡片，单卡失败不影响其他；执行中不重入。
* `saveWidget` / `removeWidget` / `renameWidget` / `moveWidget` / `setRefreshInterval`：写主进程后用返回 state 覆盖本地。
* 自动刷新：`DashboardView` 挂载时若间隔 > 0 启动 `setInterval`，离开视图即清理；间隔变更重启定时器。

### 仪表盘视图（`components/dashboard/DashboardView.tsx`）

* 页头：标题、卡片数量、刷新全部、自动刷新下拉（关闭 / 1 / 5 / 15 / 30 分钟）。
* 空状态：提示在 SQL 结果图表工具栏点击「收藏到仪表盘」。
* 网格：`grid-cols-1 xl:grid-cols-2 2xl:grid-cols-3`，卡片固定高度、内容超出隐藏。
* 顶部展示最近一次整体错误；删除使用二次确认（行内确认，不弹系统对话框）。

### 卡片（`components/dashboard/DashboardCard.tsx`）

* 头部：标题（双击或铅笔行内编辑，Enter 保存 / Esc 取消）、连接名、刷新时间。
* 操作：刷新、上移、下移、删除。
* 主体：`ResultChart` 紧凑模式；加载中显示 spinner；失败显示错误与重试；空结果显示提示。
* 收藏的 `ChartSpec` 原样渲染，图表类型 / 聚合等不在卡片内修改。

### ResultChart 调整

* 新增可选 props：`compact?: boolean`、`onSaveToDashboard?: (spec: ChartSpec) => Promise<string | void>`。
* `compact` 时隐藏整个工具栏，SVG 按容器等比缩放（`width / height: 100%`，`preserveAspectRatio` 默认），不出现内部滚动条。
* 非 compact 时工具栏新增「收藏」按钮，点击后等待回调并用现有 notice 展示「已加入仪表盘 / 已更新仪表盘卡片」或错误。
* `onSpecChange` 改为可选，compact 下不触发。

### SqlWorkspace 接线

* `onSaveToDashboard` 使用 `tab.lastSql ?? tab.sql`（已执行 SQL，而非未执行的编辑内容）、`tab.connectionId` 与当前解析后的图表配置。
* 未执行查询时返回「请先执行查询」；成功返回「已加入仪表盘」或「已更新仪表盘卡片」。

## 5. 刷新与持久化策略

| 项 | 规则 |
|---|---|
| 自动刷新 | 仅在仪表盘视图打开期间运行；默认关闭；最短 1 分钟 |
| 手动刷新 | 单卡或全部；串行执行，单卡失败隔离 |
| 首次加载 | 打开视图后自动刷新尚无结果的卡片 |
| 持久化 | 卡片（标题、连接、SQL、ChartSpec、顺序）与刷新间隔落盘；查询结果与刷新时间不落盘 |
| 上限 | 最多 12 张卡片；SQL 最多 8000 字符；标题最多 60 字 |
| 去重 | 同一连接 + 归一化 SQL 重复收藏时更新已有卡片，不新增 |
| 连接失效 | 刷新报「连接不存在」，卡片保留，可重试或删除 |

## 6. 测试与验证

* `dashboard.model.test.ts`：
  - ChartSpec 清洗：非法类型 / 聚合 / 排序回退，topN 截断，空 Y 允许。
  - 卡片清洗：缺字段丢弃、标题回退、SQL 归一化。
  - 刷新间隔白名单与回退。
  - `reorderByIds` 顺序、未知 id、缺失追加。
* 三项验证：`cd apps/desktop; npm run typecheck; npm test; npm run build`。
* 手工验收：P5.5.2-01 至 P5.5.2-08。

## 7. 验收用例

| 编号 | 用例 | 预期 |
|---|---|---|
| P5.5.2-01 | 在 SQL 图表工具栏点击「收藏」 | 提示已加入，仪表盘出现对应卡片 |
| P5.5.2-02 | 重启应用后打开仪表盘 | 卡片、顺序、刷新间隔恢复 |
| P5.5.2-03 | 手动刷新单卡 / 全部 | 数据与刷新时间更新，失败卡片独立提示 |
| P5.5.2-04 | 开启 1 分钟自动刷新并停留视图 | 按间隔刷新；离开视图后停止 |
| P5.5.2-05 | 重命名、上移 / 下移、删除 | 即时生效，重启后保持 |
| P5.5.2-06 | 对同一 SQL 再次收藏 | 更新原卡片配置，不重复创建 |
| P5.5.2-07 | 收藏含写语句的 SQL | 拒绝并提示只允许只读查询 |
| P5.5.2-08 | 删除连接后刷新卡片 | 卡片显示错误，不崩溃，可删除 |

## 8. 风险与取舍

| 风险 | 影响 | 应对 |
|---|---|---|
| 自动刷新压库 | 多卡片同时查询 | 串行刷新、最多 12 卡、最短 1 分钟、仅视图打开时运行 |
| 收藏 SQL 与连接漂移 | 刷新失败或语义变化 | 保存连接名快照，刷新失败隔离展示，不自动删除 |
| 主进程与渲染层 ChartSpec 校验重复 | 规则不一致 | 主进程白名单与 027 契约保持一致，非法值回退 |
| 结果不落盘 | 重启后需重新拉取 | 打开视图自动刷新一次；不缓存历史结果 |
| 卡片高度固定导致图表过小 | 可读性下降 | 2xl 三列、xl 两列，图表等比缩放；后续可在 P5.5.3 评估展开 |
