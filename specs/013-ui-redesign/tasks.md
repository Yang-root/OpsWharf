# 013 任务清单

## T1 主题与设计令牌

- [x] 重写 `styles.css`：`@theme inline` 映射语义色；`:root` 浅色、`[data-theme="dark"]` 深色；`[data-accent]` 覆盖 `--brand`；组件类 `btn/field/card/chip/dialog/table-shell/type-tile/kbd`；CM 语法变量；浅深滚动条；滑入/淡入动画。
- [x] 保留现有 Tailwind 类名兼容：`canvas/panel/panel-soft/line/ink/muted/brand/warn/danger`。

## T2 设置与 UI 状态

- [x] 新增 `stores/settings.store.ts`（持久化 theme/accent/editorFontSize/editorWrap，`applyAppearance`，系统主题监听）。
- [x] 新增 `stores/ui.store.ts`（view、paletteOpen、待消费的新建连接请求）。
- [x] 精简 `stores/layout.store.ts`（移除 aiWidth，侧栏 240–360）。

## T3 应用外壳

- [x] `App.tsx`：Rail + Explorer + Workspace/设置 + AiDrawer + StatusBar + CommandPalette；初始化外观；Esc 关闭抽屉。
- [x] 新增 `IconRail.tsx`（logo/工作台/AI/设置/主题/Ctrl K 提示）。
- [x] 新增 `AiDrawer.tsx`（400px 覆盖抽屉、动画，不遮挡 Rail/状态栏）。
- [x] 新增 `CommandPalette.tsx`（连接与操作搜索、键盘导航）。
- [x] 删除 `TopBar.tsx` 并清理引用。
- [x] 重绘 `StatusBar.tsx`、`ResizeHandle.tsx`。

## T4 连接浏览器

- [x] `ConnectionTree.tsx`：搜索过滤、分组折叠、连接双行卡片、hover 操作、底部导入/导出/批量、消费新建连接请求。
- [x] `ConnectionDialog.tsx`：类型磁贴 + 分组表单 + 测试结果 chip，逻辑不变。
- [x] `BatchDialog.tsx`：视觉统一。

## T5 工作区与 SQL

- [x] `WorkspaceArea.tsx`：Tab 条、欢迎页（快捷卡片 + 最近连接）、导出全部、AI 入口。
- [x] `SqlWorkspace.tsx`：工具栏、结果区、历史浮层、写确认弹窗。
- [x] `SqlEditor.tsx`：CSS 变量语法主题、字号/换行/明暗响应。

## T6 Redis 与 SSH

- [x] `RedisWorkspace.tsx`：键列表、类型徽标、详情、命令台、写确认。
- [x] `SshWorkspace.tsx`：工具栏、SFTP、隧道弹窗、状态提示。
- [x] `SshMonitor.tsx`：指标卡片与趋势线。
- [x] `SshTerminal.tsx`：主题感知配色。

## T7 AI 与设置

- [x] `AiPanel.tsx`：会话气泡、空状态、配置引导、审批、diff、输入区。
- [x] 新增 `SettingsView.tsx`：外观 / 编辑器 / AI 助手 / 安全策略 / 关于。

## T8 验证

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过（99 passed / 15 skipped，基线不退化）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [x] `npm run dev` 启动烟测通过（主进程、预加载、渲染进程与 HMR 无报错）；数据库/SSH 交互按既有约定集中人工验收。

## T9 AI 会话排版与折叠（追加）

- [x] 新增 `MarkdownText.tsx`：渲染标题、段落、粗体/斜体/删除线、行内代码、代码块（含复制）、列表、引用、表格、分隔线，消除原始星号。
- [x] 新增 `AiMessage.tsx`：执行摘要行（已完成 / 用时 / 工具数）可展开折叠；思考过程与工具调用默认收起，执行中自动展开。
- [x] 长回答支持「收起 / 展开全文」，流式过程中不折叠。
- [x] 助手回答改为无气泡正文排版，用户消息改为浅灰气泡；建议 SQL 卡片保留。
- [x] `npm run typecheck`、`npm test`（99 passed / 15 skipped）、`npm run build` 通过。

## T10 AI 面板改为停靠布局（追加）

- [x] `AiDrawer` 由覆盖层改为布局内停靠面板，工作区自动让出宽度，不再遮挡 SQL 工具栏按钮。
- [x] 新增 AI 面板拖拽调宽（320–560px，默认 420px）。
- [x] 窗口宽度小于 1260px 时，打开 AI 自动收起连接栏；关闭 AI 自动恢复。
- [x] `npm run typecheck`、`npm run build` 通过。

## T11 SSH 终端独立配色（追加）

- [x] `settings.store` 新增 `terminalTheme`（默认 `black`，另提供「跟随应用」），持久化保存。
- [x] xterm 使用独立黑色调色板（近黑背景、浅色文字、靛蓝光标），不再随浅色应用主题变白；容器留白同步为黑色。
- [x] 设置 →「编辑器与终端」新增终端配色切换，为后续更多配色预设预留入口。
- [x] `npm run typecheck`、`npm run build` 通过。

## T12 AI 查询结果定向到工作区（追加）

- [x] `shared/api.ts` 新增 `AiWorkspaceAction`（sql_result / sql_error / open）与 `AiEvent.workspace`。
- [x] `tools.ts`：`ops_mysql_query` 推送完整结果到 SQL Tab，仅向模型返回元数据摘要与 ≤10 行样例；Redis scan 推送 db/pattern 并返回摘要；Redis overview/inspect/command、SSH metrics/list_dir 推送对应工作区打开动作。
- [x] `engine.ts` 注入 `publishWorkspace`，以 `workspace` 事件推送渲染层。
- [x] 新增 `renderer/src/lib/ai-workspace.ts`：应用动作，打开/复用工作区 Tab、切换视图、注入 SQL 结果。
- [x] `workspace.store.ts` 新增 `applySqlResult`；`RedisTab` 增加 `pattern/scanNonce`，`openRedisTab` 支持 db/pattern。
- [x] `RedisWorkspace.tsx` 响应 AI 指定 db/pattern，避免重复扫描。
- [x] `sql-suggestion.ts` 新增只读判定、SQL 块剥离、解释意图判定及单测。
- [x] `ai.store.ts` 处理 `workspace` 事件；Copilot 只读建议自动写入并执行，标记 `autoRan`，否则保留手动建议卡。
- [x] `AiMessage.tsx` autoRan 时隐藏 SQL、显示"已写入并执行，结果见工作区"状态；展示 Agent 工作区引用。
- [x] 更新 `AiPanel.tsx` 文案与 `copilot-prompt.ts` 输出约束。
- [x] `npm run typecheck`、`npm test`（104 passed / 15 skipped）、`npm run build` 通过。

## T13 AI 数据可视化（追加）

- [x] `shared/api.ts` 新增 `ChartType`、`ChartSpec` 与 `AiWorkspaceAction.chart`。
- [x] `tools.ts` 缓存最近一次查询结果，新增 `ops_render_chart`（bar / line / pie），校验列名与数值列，并把图表动作推送到工作区。
- [x] `workspace.store.ts` 增加 `resultView/chart`、`applyChartResult`、`setResultView`、`setChartSpec`。
- [x] 新增 `lib/chart-data.ts`：数值列识别、默认配置、配置回退、分类聚合与记录数统计。
- [x] 新增 `components/workspace/ResultChart.tsx`：柱状图 / 折线图 / 饼图、X/Y 列切换、标题编辑、PNG/SVG 导出。
- [x] `SqlWorkspace.tsx` 结果区新增「表格 / 图表」切换，AI 图表动作自动打开图表视图。
- [x] `ai-workspace.ts` 应用 `chart` 动作并展示聊天引用；`AiMessage` 对图表结果同样隐藏 SQL 块。
- [x] `chart-data.test.ts` 覆盖数值识别、默认配置、聚合、记录数与配置回退。
- [x] `npm run typecheck`、`npm test`（115 passed / 15 skipped）、`npm run build` 通过。

## T14 Agent 工具集刷新（追加）

- [x] `session-state` / `session-store` 持久化 Agent 工具指纹（名称 + 描述 + 参数 schema）。
- [x] `engine.ts` 启动时比对指纹；工具集变化则新建 Agent 会话，避免恢复缓存了旧工具列表的会话。
- [x] Copilot 不挂载工具，仍按原有逻辑恢复会话。
- [x] `npm run typecheck`、`npm test`（115 passed / 15 skipped）、`npm run build` 通过。

## T15 结果区高度可调（追加）

- [x] SQL 编辑区与结果区之间新增水平拖拽分隔条（20%–80%，双击还原）。
- [x] 结果区标题栏新增展开/还原按钮，高度持久化到 `ops:sql-result-height:v1`。
- [x] 图表 SVG 按可用高度自适应缩放，避免只按宽度放大导致底部被截断。
- [x] `npm run typecheck`、`npm test`（115 passed / 15 skipped）、`npm run build` 通过。

## T16 折线图面积填充修复（追加）

- [x] 修正面积多边形顶点顺序为“左下 → 数据点 → 右下”，消除自交产生的交叉三角。
- [x] 折线、数据点与 X 轴统一使用 `lineX` 计算，保持对齐。
- [x] `npm run typecheck`、`npm test`（115 passed / 15 skipped）、`npm run build` 通过。
