# 013 前端界面重设计（Light-first Workspace UI）

## 1. 背景与目标

现有界面为深色四栏（顶栏 + 连接栏 + 工作区 + AI 侧栏），视觉较重、层级偏弱。`前端参考/` 下 6 张 Xboard 截图提供了可借鉴的方向：近白背景、白色卡片、hairline 边框、窄全局图标栏、连接卡片、干净数据表格、卡片式设置页、AI 独立会话。

目标：融合参考产品的信息密度与克制感，但不照搬，形成本产品自己的运维工作台：

* 浅色为默认、深色可切换，同一套语义色令牌驱动全界面。
* 最左 52px 全局图标栏 + 264px 连接浏览器 + 工作区；AI 改为右侧可展开抽屉。
* 靛蓝 `#4F46E5` 为强调色，另提供 5 个可选强调色。
* 新增 `Ctrl+K` 命令面板、设置视图、更精细的空状态与连接类型磁贴。
* 不改变任何已有业务行为（多 Tab、重命名、导出、分组、批量、写确认、AI 审批/审计、SSH 监控/隧道/SFTP）。

## 2. 设计原则

1. **表面分层**：画布 `canvas` < 卡片 `panel` < 浮层（shadow）。浅色靠边框与极浅阴影分层，不靠大面积色块。
2. **紧凑但不拥挤**：正文 12–13px，元信息 10–11px；控件高 28–32px；表格行高 30px。
3. **一处强调**：仅主操作、选中态、聚焦环使用强调色；危险操作用 `danger`，不用绿色按钮。
4. **图标先行**：连接类型、导航、操作均使用 14–16px lucide 图标，选中态用品牌浅底 + 品牌色图标。
5. **空状态有方向**：每个空状态包含图标、解释、下一步动作，不出现"暂无数据"孤句。
6. **可发现性**：`Ctrl+K` 提示常驻底部状态栏与命令面板入口；快捷键在设置页可查。

## 3. 视觉规范

### 3.1 语义色令牌（CSS Variables + Tailwind `@theme inline`）

| Token       | Light                                 | Dark                                         |
| ----------- | ------------------------------------- | -------------------------------------------- |
| canvas      | `#F5F6F8`                             | `#0C0E12`                                    |
| panel       | `#FFFFFF`                             | `#14171D`                                    |
| panel-soft  | `#F3F4F7`                             | `#1B1F27`                                    |
| line        | `#E7E9EE`                             | `#272C36`                                    |
| line-strong | `#D9DCE4`                             | `#333947`                                    |
| ink         | `#171A20`                             | `#E9EBF1`                                    |
| muted       | `#6D7484`                             | `#8B93A5`                                    |
| brand       | `#4F46E5`（可换）                         | `#6366F1`（可换）                                |
| brand-soft  | `color-mix(in srgb, brand 9%, white)` | `color-mix(in srgb, brand 18%, transparent)` |
| success     | `#15803D`                             | `#34D399`                                    |
| warn        | `#B45309`                             | `#FBBF24`                                    |
| danger      | `#DC2626`                             | `#F87171`                                    |
| info        | `#2563EB`                             | `#60A5FA`                                    |

强调色预设（`data-accent`，只覆盖 `--brand`）：indigo `#4F46E5`、violet `#7C3AED`、blue `#2563EB`、teal `#0D9488`、emerald `#059669`、rose `#E11D48`。

### 3.2 字体、圆角、阴影

* 字体：`PingFang SC / Microsoft YaHei / system-ui`；等宽 `JetBrains Mono / Cascadia Code / Consolas`。
* 圆角：控件 8px、卡片 12px、弹窗 16px、索引图标容器 8–10px。
* 阴影：`--shadow-card: 0 1px 2px rgb(16 24 40 / 4%)`；浮层 `0 18px 48px -12px rgb(16 24 40 / 24%)`；深色下改用黑色高透明度。
* 聚焦环：`0 0 0 3px color-mix(in srgb, brand 18%, transparent)`。

### 3.3 组件样式类（`styles.css` 的 `@layer components`）

`btn` / `btn-primary` / `btn-secondary` / `btn-ghost` / `btn-danger`、`icon-btn`、`field`、`chip`、`card`、`dialog-backdrop`、`dialog-panel`、`table-shell`、`type-tile`、`kbd`。所有按钮主文字使用 `brand-ink`（白），替换现有 `text-[#04331c]`。

### 3.4 代码区域

* CodeMirror：去掉 `oneDark`，改为引用 CSS 变量的语法高亮（`--cm-keyword/string/number/comment/operator/type`），随主题即时切换；字号与自动换行读取设置。
* xterm：使用独立的终端配色设置，默认「经典黑」，不随应用浅色主题变白；可切换为「跟随应用」，后续可继续扩展配色预设。

## 4. 布局

```
┌──────┬───────────────────┬──────────────────────────────────────────┐
│ Rail │ Explorer (264)    │ Workspace                                │
│ 52   │ 连接标题 + 新建     │ TabStrip 40                              │
│      │ 搜索框             │ Per-tab Toolbar 40                       │
│ logo │ 分组/连接卡片       │ Content                                  │
│ nav  │ …                 │                                          │
│      │ 底部导入导出        │                          [AI Drawer 400]│
├──────┴───────────────────┴──────────────────────────────────────────┤
│ StatusBar 24                                                         │
└──────────────────────────────────────────────────────────────────────┘
```

* **IconRail**：品牌 logo 方块（点击回工作台）、工作台、AI 助手、设置；底部主题切换（Sun/Moon）、`Ctrl K` 提示。选中项：品牌浅底 + 品牌图标，左侧 2px 品牌指示条。
* **Explorer**：标题「连接」+ 数量 + 主按钮「新建」；搜索框实时过滤名称/主机；分组可折叠；连接行为两行卡片（类型彩色图标块、名称、`host:port`、右侧类型缩写、环境圆点）；hover 显示编辑/删除；底部「批量 / 导入 / 导出」。
* **Workspace**：顶部 Tab 条（图标 + 名称 + hover 关闭，活动 Tab 为白底卡片/深色下 `panel-soft`，底部 2px 品牌线）；右侧「导出全部」「AI」按钮。无 Tab 时显示欢迎页（logo、标题、4 个快捷卡片：新建连接 / 命令面板 / AI 助手 / 设置 + 最近连接）。
* **AI Drawer**：停靠在布局右侧（默认 420px，可拖拽 320–560px），不覆盖工作区，左侧边框分隔；宽度不足 1260px 时自动收起连接栏把空间让给工作区。打开有 180ms 滑入动画；Esc 关闭；保留 Copilot/Agent 切换、审计导出、API Key 配置、审批卡片、SQL diff 应用。
* **Settings**：占满工作区（隐藏 Explorer），内容最大宽 880px 居中，分区卡片：外观 / 编辑器 / AI 助手 / 安全策略 / 关于。
* **StatusBar**：24px，左侧当前 SSH 主机与监控指标（有 SSH 活动时）/「就绪」；中间快捷键提示；右侧版本与平台。
* **CommandPalette**：`Ctrl/Cmd+K` 打开，居中 560px 浮层，搜索并分组（连接 / 操作），↑↓ 选择、Enter 执行、Esc 关闭。

## 5. 功能与文件变更

| 文件                                         | 变更                                                                                                                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/renderer/src/styles.css` | 重写：明暗令牌、5 强调色、基础样式、组件类、CM 语法变量、滚动条、动画                                                                                                                       |
| `stores/settings.store.ts`（新增）             | 持久化 `theme(light/dark/system)`、`accent`、`editorFontSize(12–15)`、`editorWrap`；`applyAppearance()` 设置 `data-theme`/`data-accent` 并监听系统主题；`useResolvedTheme()` |
| `stores/ui.store.ts`（新增）                   | `view: 'workbench' \| 'settings'`、`paletteOpen`、`newConnectionNonce`，及对应 action                                                                             |
| `stores/layout.store.ts`                   | 移除 AI 宽度与 setter（抽屉固定宽），侧栏范围 240–360，保留 aiCollapsed/aiMode                                                                                                  |
| `App.tsx`                                  | 新外壳：Rail + Explorer + Workspace/设置 + AiDrawer + StatusBar + CommandPalette；初始化外观；Esc 关抽屉                                                                    |
| `components/layout/IconRail.tsx`（新增）       | 全局导航、AI、设置、主题切换、快捷键提示                                                                                                                                       |
| `components/layout/TopBar.tsx`             | 删除（功能并入 Rail / TabStrip）                                                                                                                                    |
| `components/layout/StatusBar.tsx`          | 重绘；保留 SSH 指标与 appInfo                                                                                                                                       |
| `components/layout/AiDrawer.tsx`（新增）       | 右侧停靠面板（默认 420px、可拖拽），不遮挡工作区按钮                                                                                                                               |
| `components/layout/CommandPalette.tsx`（新增） | 搜索连接与操作；打开连接 = 复用 openSql/Redis/SshTab                                                                                                                      |
| `components/layout/ResizeHandle.tsx`       | 样式改为 4px 热区 + 居中 1px 线，hover 变品牌色                                                                                                                           |
| `components/sidebar/ConnectionTree.tsx`    | 搜索、折叠、连接卡片、底部导入导出、监听 `newConnectionNonce` 打开新建                                                                                                              |
| `components/sidebar/ConnectionDialog.tsx`  | 620px 弹窗；顶部 MySQL/Redis/SSH 磁贴（彩色图标 + 端口提示），表单分组、测试结果 chip；逻辑不变                                                                                             |
| `components/sidebar/BatchDialog.tsx`       | 仅视觉统一（dialog/btn/field）                                                                                                                                     |
| `components/workspace/WorkspaceArea.tsx`   | Tab 条重绘、欢迎页、导出全部、AI 入口；保留重命名/关闭/隐藏逻辑                                                                                                                        |
| `components/workspace/SqlWorkspace.tsx`    | 工具栏、编辑器卡片、结果表格/状态行、历史浮层、写确认弹窗重绘；逻辑不变                                                                                                                        |
| `components/workspace/SqlEditor.tsx`       | 去 oneDark；CSS 变量语法主题；Compartment 响应字号/换行/明暗                                                                                                                 |
| `components/workspace/RedisWorkspace.tsx`  | 键列表卡片、类型徽标、详情面板、命令台重绘；逻辑不变                                                                                                                                  |
| `components/workspace/SshWorkspace.tsx`    | 工具栏、连接状态、SFTP 面板、隧道弹窗重绘；逻辑不变                                                                                                                                |
| `components/workspace/SshMonitor.tsx`      | 四张指标卡片 + 折线配色随主题                                                                                                                                            |
| `components/workspace/SshTerminal.tsx`     | 独立终端配色（默认经典黑，可在设置切换）                                                                                                                                        |
| `components/ai/AiPanel.tsx`                | 会话气泡、模式切换、配置引导、审批卡片、diff 预览、输入区重绘                                                                                                                           |
| `components/settings/SettingsView.tsx`（新增） | 五个分区；主题/强调色/字号/换行真实生效；AI Key 配置与审计导出；关于读取 `app.getInfo()`                                                                                                   |

## 6. 交互与状态

* 外观持久化键：`ops.appearance.v1`，首帧前由 store 初始化读取；系统主题变化时若为 `system` 自动跟随。
* 快捷键：`Ctrl/Cmd+K` 命令面板；`Ctrl/Cmd+Enter` 执行 SQL（保留）；`Esc` 关闭命令面板/AI 抽屉（输入框内不拦截）。
* 命令面板动作：打开各连接、切换主题、打开 AI、打开设置、关闭当前 Tab。
* 连接搜索仅影响显示，不改变分组数据；分组折叠状态为组件本地 state。
* 写确认、Redis 写确认、AI 审批、删除确认等安全交互文案与门槛不变。
* SSH 强制只读、Redis/SSH 只读标记、AI 审计导出等既有约束不变。

## 7. AI 查询结果定向到工作区（T12）

### 7.1 问题与目标

当前自然语言查询经 Agent 工具执行后，完整结果 JSON 回到模型，模型再在 AI 对话框里输出 SQL 和表格；大量数据挤占对话区，主工作区反而看不到结果，无法完成"查询数据"的核心目的。

目标：

* 自然语言查询产生的 SQL 自动写入对应 SQL Tab 并执行，完整结果只显示在中间工作区的结果表格中。
* AI 对话框只保留简短结论、执行摘要与"结果已显示在工作区"的提示，不再输出 SQL 正文和大段数据表格。
* Redis、SSH 工具结果同样把用户带到对应工作区面板，聊天中只保留摘要。
* 写操作安全边界不变：只自动执行只读 SQL；写 SQL 仍由工作区二次确认。

### 7.2 数据流

Agent：

```
自然语言 → ops_mysql_query（主进程执行只读 SQL）
          ├─ publishWorkspace({ kind:'sql_result', connectionId, sql, result })
          │    → ai:event { type:'workspace', action } → 渲染层打开/复用 SQL Tab
          │    → 写入 SQL、直接注入结果表、切到工作台视图
          └─ 工具返回元数据摘要（列名、行数、耗时、截断、少量样例行）
               → 模型只输出 1–3 行结论，不复述 SQL/数据
```

Copilot：

````
用户请求（带当前连接上下文）→ 模型返回唯一 ```sql 块
→ 渲染层 done 事件提取 SQL
→ 若为只读且存在目标连接：写入对应 SQL Tab 并执行，消息标记 autoRan
→ 若为写语句/无连接/解释优化意图：保留原手动"建议 SQL"卡片
````

### 7.3 文件与实现

| 文件                                                     | 变更                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared/api.ts`                                        | 新增 `AiWorkspaceAction`（`sql_result` / `sql_error` / `open`）与 `AiEvent.workspace`；`open` 支持 `workspace: 'redis' \| 'ssh'`、`db?`、`pattern?`                                                                                                                                                |
| `main/ai/mcp/tools.ts`                                 | `OpsToolOptions` 增加 `publishWorkspace`；`ops_mysql_query` 执行后推送 `sql_result`、异常推送 `sql_error`，仅向模型返回元数据摘要 + ≤10 行样例；`ops_redis_scan` 推送 `open redis`（含 db/pattern），仅返回计数与 ≤10 个样例键；`ops_redis_overview/inspect/command`、`ops_ssh_metrics/list_dir` 推送对应 `open` 动作；工具描述注明"结果在工作区展示，不要复述数据" |
| `main/ai/engine.ts`                                    | `createOpsTools` 注入 `publishWorkspace`，通过 `emit({ type:'workspace', mode:'agent', ... })` 推送                                                                                                                                                                                             |
| `renderer/src/lib/ai-workspace.ts`（新增）                 | `applyAiWorkspaceAction`：按 connectionId 查连接，`setView('workbench')`；SQL 打开/复用 Tab 并 `applySqlResult`；Redis 打开 Tab 并注入 db/pattern 触发扫描；SSH 打开 Tab；返回 `AiWorkspaceRef` 供聊天展示                                                                                                                |
| `renderer/src/stores/workspace.store.ts`               | 新增 `applySqlResult(id, { sql, result?, error? })`（直接注入结果并记录历史）；`RedisTab` 增加 `pattern`、`scanNonce`；`openRedisTab(connection, { db?, pattern? })` 复用 Tab 时更新参数并递增 nonce                                                                                                                   |
| `renderer/src/components/workspace/RedisWorkspace.tsx` | 初始 pattern 读取 Tab；扫描函数支持显式 db/pattern；监听 `scanNonce` 重新扫描；移除 db 变化与挂载重复扫描                                                                                                                                                                                                                |
| `renderer/src/lib/sql-suggestion.ts`                   | 新增 `isReadOnlySuggestion(sql)`（单条 SELECT/SHOW/EXPLAIN/DESC/WITH，排除 INTO OUTFILE/FOR UPDATE/多语句）与 `stripSqlSuggestion(text)`（移除最后一个 SQL 块）；新增 `isExplainIntent(text)` 排除"解释/优化/改写/评审"类请求                                                                                                  |
| `renderer/src/stores/ai.store.ts`                      | `AiMessage` 增加运行时字段 `autoRan?`、`workspaces?`（历史恢复时清空）；处理 `workspace` 事件并追加工作区引用；Copilot `done` 时对只读建议自动写入并执行，成功后标记 `autoRan`，否则保留手动建议卡                                                                                                                                                   |
| `renderer/src/components/ai/AiMessage.tsx`             | `autoRan` 时隐藏 SQL 代码块，展示"已写入「Tab」并执行 · N 行 · Xms，结果见工作区"状态条（失败为红色）；展示 Agent 工作区引用 chip；不再渲染大段数据                                                                                                                                                                                          |
| `renderer/src/components/ai/AiPanel.tsx`               | 更新 Copilot 空状态文案：只读 SQL 自动执行，结果显示在工作区                                                                                                                                                                                                                                                    |
| `main/ai/copilot-prompt.ts`                            | 输出要求改为：正文只给结论；需要查询时给唯一 \`\`\`sql 块供应用自动执行；不得重复 SQL、不得罗列/编造结果数据行与表格                                                                                                                                                                                                                       |
| `renderer/src/lib/sql-suggestion.test.ts`              | 补充只读判定、SQL 块剥离、解释意图用例                                                                                                                                                                                                                                                                    |

### 7.4 边界与安全

* Agent 只自动展示只读工具结果；`ops_mysql_write` / `ops_redis_write` / `ops_sftp_write` 仍走既有审批，不触发自动执行。
* Copilot 自动执行前再次做只读校验；写语句、多语句、无匹配连接、用户要求解释/优化时一律回退为手动建议卡。
* 结果注入使用主进程已执行的真实 `QueryResult`，不在渲染层二次执行，避免重复查询与结果不一致。
* 工具向模型返回的样例行最多 10 行，并在结果中明确提示"不要在回复中复述数据"。

### 7.5 验收

* Agent 输入"查询 xxx 表最近 10 条数据"：AI 聊天仅显示结论/摘要；SQL Tab 自动出现并填入 SQL；下方结果表显示完整结果，可导出。
* Agent 查询 Redis 键：自动打开 Redis 工作区并切到指定 db、应用 pattern，键列表可见；聊天不罗列键。
* Copilot 输入查询类自然语言：SQL 自动写入当前连接 SQL Tab 并执行，聊天不显示 SQL 块，仅显示执行状态与结论。
* Copilot 要求"解释/优化这条 SQL"：不自动执行，保留建议 SQL 卡片。
* `npm run typecheck`、`npm test`、`npm run build` 全部通过。

## 8. AI 数据可视化（T13）

### 8.1 目标

Agent 不再用 ASCII / 文本条形图回应用户，而是把查询结果渲染成工作区内的真实图表：

* 支持柱状图、折线图、饼图，自动选择分类列与数值列。
* 图表在 SQL Tab 的结果区展示，可在「表格 / 图表」间切换，也可调整 X/Y 列与标题。
* 支持导出 PNG / SVG。
* 聊天只保留结论与「图表「Tab」· 类型 · N 行」引用，不输出 ASCII 图、SQL 或数据行。

### 8.2 数据流

```
自然语言“按城市生成条形图”
→ ops_mysql_query 执行查询（结果写入工作区并缓存）
→ ops_render_chart { chartType, xColumn, yColumn, title }
→ publishWorkspace({ kind:'chart', sql, result, chart })
→ 渲染层 applyChartResult：写入 SQL、注入结果、切到图表视图
→ 模型只回复 1–2 句结论
```

`ops_render_chart` 也可直接传 `sql` 重新执行只读查询；不传则复用该连接最近一次查询结果。列名不存在或 Y 列不是数值列时返回明确错误，由模型改用正确列或按记录数统计。

### 8.3 文件与实现

| 文件                                                      | 变更                                                                                      |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `shared/api.ts`                                         | 新增 `ChartType`、`ChartSpec`、`AiWorkspaceAction.chart`                                    |
| `main/ai/mcp/tools.ts`                                  | 按连接缓存最近一次查询；新增 `ops_render_chart` 工具；校验列名/数值列；推送 `chart` 动作；`ops_mysql_query` 摘要提示可生成图表 |
| `renderer/src/lib/ai-workspace.ts`                      | 应用 `chart` 动作，写入 SQL、注入结果并切换到图表视图                                                       |
| `renderer/src/stores/workspace.store.ts`                | `SqlTab` 增加 `resultView`、`chart`；新增 `applyChartResult`、`setResultView`、`setChartSpec`   |
| `renderer/src/lib/chart-data.ts`（新增）                    | 数值列识别、默认/回退配置、按分类聚合、记录数统计、数值缩写                                                          |
| `renderer/src/components/workspace/ResultChart.tsx`（新增） | SVG 柱状/折线/饼图、X/Y/标题配置、PNG/SVG 导出、主题色适配                                                  |
| `renderer/src/components/workspace/SqlWorkspace.tsx`    | 结果区「表格 / 图表」切换；图表视图渲染 `ResultChart`；编辑区与结果区之间可拖拽调整高度，支持一键展开/还原并持久化                      |
| `renderer/src/components/ai/AiMessage.tsx`              | 图表结果同样隐藏 SQL 块，展示工作区引用                                                                  |
| `renderer/src/lib/chart-data.test.ts`（新增）               | 覆盖数值识别、默认配置、聚合、计数与配置回退                                                                  |

### 8.4 边界

* 图表只读取查询结果，不新增写能力；`ops_render_chart` 的 SQL 仍走只读执行。
* 图表视图跟随 Tab，不影响 CSV/JSON 导出；PNG/SVG 由渲染层本地导出。
* 单图最多展示 60 个分类；饼图超过 10 类时合并为「其他」。
* Agent 会话恢复时校验工具指纹（名称 + 描述 + 参数 schema）；工具变化会新建 Agent 会话，避免模型沿用旧工具列表。Copilot 无工具，仍可正常恢复。

### 8.5 验收

* Agent 输入“按城市生成条形图”：工作区自动打开真实柱状图，聊天只显示结论与图表引用。
* 图表可切换柱状/折线/饼图、切换 X/Y 列、修改标题，PNG/SVG 可导出。
* 结果区可通过拖拽分隔条或标题栏按钮放大，图表按可用高度缩放，完整可见。
* 手动执行查询后点击「图表」可按结果列自动生成图表。
* `npm run typecheck`、`npm test`、`npm run build` 全部通过。

## 9. 非目标

* 不新增数据库类型、不新增后端 IPC、不修改主进程逻辑。
* 不实现参考图中的「格式化 / 执行计划 / 新建表 / 增删行」等未落地功能。
* 不打包、不发布、不 commit。

## 10. 验收

1. 首屏为浅色；Rail 主题按钮与设置页均可切换浅/深/跟随系统，重启后保持；强调色切换即时生效。
2. 布局为 Rail + Explorer + Workspace；AI 为右侧停靠面板，可展开/收起/拖拽宽度，不遮挡工作区按钮；Copilot/Agent、审批、diff 应用、审计导出可用。
3. 连接搜索、分组折叠、新建/编辑/删除、批量、导入导出、类型磁贴均可用。
4. SQL：多 Tab、重命名、执行、历史、CSV/JSON 导出、写确认、错误与截断提示可用；浅深色下语法高亮与表格清晰。
5. Redis：扫描、pattern、库切换、详情、命令台、写确认可用。
6. SSH：连接状态、终端、监控、SFTP、隧道面板可用；浅色终端可读。
7. 设置页五项分区完整，快捷键列表与实际一致；关于信息来自主进程。
8. `npm run typecheck`、`npm test`、`npm run build` 全部通过；`npm run dev` 人工检查浅/深色主要流程。

## 11. 验证命令

```powershell
cd g:\agent运维工具\apps\desktop
npm run typecheck
npm test
npm run build
npm run dev
```
