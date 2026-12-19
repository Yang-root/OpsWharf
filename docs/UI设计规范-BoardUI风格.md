# OpsWharf UI 设计规范（BoardUI 风格·v2 落地版）

> 范围：`apps/desktop/src/renderer`，React + Tailwind CSS v4，自研实现，不引入 BoardUI 包。
> 本版本解决上一轮「只换变量、页面看不出变化」的问题：把暖白画布、浮层卡片、层级排版和进场动效落实到壳层、基础组件与核心页面。
> 所有原有业务逻辑、接口、数据结构保持不变，仅改造表现层与交互反馈。

---

## 1. 视觉基调

| 维度 | 规范 |
| --- | --- |
| 画布 | 暖白 `#f2f0ec`，由 `#root` 叠加两团极淡径向氛围光（以强调色与琥珀色为源），不再是冷灰底 |
| 卡片 | 纯白面板 + 20px 大圆角（壳层面板与内层卡片统一 20px）+ 暖调多层柔和阴影 |
| 线条 | 弱化边界：分割线 `#e9e6e0`，悬停描边 `#d6d2ca`；模块尽量靠留白和阴影区分 |
| 文字 | 暖深灰 `#1e1d1a`（非纯黑）；次要文字 `#75716b`；页面标题 26px / 行高 34 / 字重 660；分区标题 15px / 620 |
| 状态色 | 低饱和柔和色块：成功 `#dcf6e6/#157f45`、等待 `#fcf0cb/#986100`、失败 `#ffe4e2/#ce2c2c`、信息 `#e2edff/#245fd6` |
| 深色模式 | 中性暖暗灰：画布 `#111110`、面板 `#1a1917`、柔面 `#24221f`、描边 `#2d2b27`、正文 `#f3f1ec`，卡片与背景对比度压低 |

强调色选项扩充为 7 个：靛蓝、紫罗兰、海蓝、青碧、翠绿、玫瑰、**暖橙（新增）**，由 `data-accent` 切换，深浅色各自校准；偏好备份/恢复同步支持 `orange`。

---

## 2. 设计 Token（`styles.css`）

### 2.1 色彩与阴影变量

- 背景/表面：`--app-canvas`、`--app-panel`、`--app-panel-soft`、`--app-panel-inset`
- 描边：`--app-line`、`--app-line-strong`
- 文字：`--app-ink`、`--app-muted`
- 品牌：`--app-brand`、`--app-brand-soft`、`--app-brand-soft-strong`、`--app-brand-ink`
- 语义色：`--app-success(-bg)`、`--app-warn(-bg)`、`--app-danger(-bg)`、`--app-info(-bg)`
- 阴影（v2 加强层次）：
  - `--app-shadow-card`：`0 1px 2px rgb(32 28 22/4%), 0 2px 6px -1px rgb(32 28 22/5%)`
  - `--app-shadow-hover`：`0 2px 4px / 0 10px 24px -8px / 0 20px 40px -20px`
  - `--app-shadow-sidebar`：壳层浮起阴影 + 1px 暖描边
  - `--app-shadow-pop`：弹窗大阴影；`--app-shadow-dropdown`：下拉阴影
  - `--app-shadow-nav-selected`：选中导航的描边 + 高光 + 品牌投影
- 渐变：`--app-brand-gradient(-hover/-active/-disabled)`

### 2.2 圆角阶梯

| Token / 场景 | 圆角 |
| --- | --- |
| 控件（按钮、输入框、分段项） | 11px（`--radius-2lg`） |
| 标签 chip | 7px |
| 内层卡片 | 20px（`.card`） |
| 壳层面板（主区 / 侧栏 / AI 面板 / 图标栏 / 同级页面卡片） | 20px（`rounded-[20px]`） |
| 弹窗 | 28px |
| 图标底块 | 12–16px（`.brand-tile` / 22px 欢迎页大图标） |

### 2.3 新增工具类与动效

- `.view-enter`：视图切换进场（透明度 + 8px 上移 + 轻微缩放，300ms 缓出）
- `.hero-glow`：欢迎页品牌色氛围光
- `.tone-blue / .tone-violet / .tone-amber / .tone-teal / .tone-rose`：彩色图标底块（含深色模式校色）
- `.suggest-chip`：AI 空状态建议胶囊，悬浮变品牌色并上抬
- `.surface-hover`：抬升 2px + 阴影增强
- `.brand-tile`：品牌图标底块（渐变底 + 内描边 + 顶部高光）

---

## 3. 基础组件规范

| 组件 | 规范 |
| --- | --- |
| 按钮 `.btn` | 高 34、圆角 11、字号 13、字重 550；按下 `scale(0.97)` 弹性回弹；主按钮改为**扁平品牌实色**（`background: var(--app-brand)`，悬浮/按下用 `color-mix` 加深，不再用高光渐变），禁用态柔面 + 内描边；次按钮白底 + 柔和阴影，悬浮加深描边；危险按钮低饱和红 |
| 图标按钮 `.icon-btn` | 30×30、圆角 10、悬浮底色、按下缩至 0.92 |
| 输入框 `.field` | 高 34、圆角 11、13px；悬浮浅底；聚焦 3.5px 品牌柔光环 |
| 卡片 `.card` | 20px 圆角、1px 描边、卡片阴影；`.card-soft` 柔面 |
| 状态标签 `.chip` | 22px 高、7px 圆角、字重 550 |
| 分段控件 `.segmented` | 圆角 12 轨道、26px 项、选中白底 + 双层轻阴影 |
| 导航项 `.nav-item` | 12px 圆角、8×10 内距；选中态为**品牌柔底胶囊**（`--app-brand-soft` + 品牌色文字/图标 + 20% 品牌内描边 + 字重 550），不再用实心渐变条；按下微缩 |
| 弹窗 `.dialog-panel` | 28px 圆角 + `shadow-pop`；遮罩 40% 暖黑 + 8px 高斯模糊 |

---

## 4. 壳层与页面落地

### 4.1 整体壳层（`App.tsx`）
- 顶部为自绘窗口抬头（`TitleBar`，高 32px），下方为画布区：**全壳层统一 3px 栅格**——左右下内边距 3px（`px-[3px] pb-[3px]`），图标栏↔主列间隙 3px（`gap-[3px]`）；连接栏↔工作区↔AI 面板之间的 `ResizeHandle` 直接占满 3px 间隙（`w-[3px]`，不占布局宽度的 `::before` 伪元素把拖拽热区左右各外扩 3px 保证可抓取）。
- 已移除底部状态栏（`StatusBar`）：主列不再保留底部横条，**图标栏、连接栏、工作区、AI 面板四个面板底部对齐**，同一条 3px 底边距收口。
- 主面板、连接栏、AI 面板、图标栏均为 20px 圆角浮层（`rounded-[20px]`），统一 `shadow-sidebar`。
- 非工作台视图切换时包一层 `view-enter`（以 `view` 为 key）实现进场动画。

### 4.2 图标栏 / 侧栏（`IconRail.tsx`）
- 收起态宽 64px：顶部品牌图标可回工作台，下方分隔线；导航图标 38×38、圆角 12，选中为**品牌柔底瓦片**（`.nav-tile-active`：`--app-brand-soft` + 品牌色图标 + 22% 品牌内描边 + 卡片阴影，与 `.brand-tile` / `.icon-btn.is-active` 同一套柔色语言），悬浮上抬 1px；底部工具组（命令面板、AI、设置、主题、展开）增加分隔线，未读角标改为圆角矩形 + `ring-panel`。
- 展开态宽 200px：品牌头 30px 图标 + 15px 标题；快速搜索改为 36px 高圆角条（内嵌 `kbd`）；分组标题 11px 加字距；底部外观卡保持柔面；「设置」只保留底部固定入口、工作台统一由「AI 工作台 → 工作台」进入（已移除分组列表中的重复项「设置」「终端与数据」）。导航行内距收紧为 `8px`、图标与文字间距 `8px`，滚动区与底部操作区统一 `px-1`。
- 展开态侧栏拆为「固定区（品牌头 + 快速搜索）+ `railRef` 独立滚动区 + 固定底部操作区」，滚动导航不再把品牌头滚走；`.nav-item` 补齐 `focus-visible` 样式。

### 4.3 连接栏（`ConnectionTree.tsx`）
- 头部：分区标题 + 计数徽标（圆角矩形）、副标题为「本地直连」（原「单击连接打开工作区」文案已移除）、主按钮高 32px。
- 搜索：36px 高、圆角 12、`field-soft`。
- 列表项：圆角 2xl、悬浮带描边 + 卡片阴影；选中态品牌柔底 + 内描边 + 卡片阴影；标题 13px、地址 11.5px 等宽。
- 状态灯：连接名后的 6px 圆点承担全部状态表达（列表内不显示「测试/已连接」等状态文字），悬浮 `title` 给出具体状态：SSH 会话「已连接」或已打开的非 SSH 标签显示绿灯 `bg-success` + 22% 绿色柔光环；「连接中」橙灯 `bg-warn` + 22% 柔光环；「连接失败 / 已断开」红灯 `bg-danger` + 22% 柔光环；未打开时保持环境色（生产红 / 测试橙 / 本地灰）。SSH 工作区头部状态区不再带圆点，只保留文字（`已连接 / 连接中… / 未连接 · SSH`）。
- 底部操作条：整块 `panel-soft` 圆角 2xl，三个按钮 `px-0.5` 收窄内边距，保证窄面板下不裁切。
- 宽度：右缘 `ResizeHandle` 拖动 / 方向键调节，范围 200–360px（默认 268px，双击恢复默认；最小 200px 时列表名称与地址自动截断，头部「连接 + 新建」和底部操作条仍完整显示）。
- 显隐切换：在工作台视图再次点击左侧「工作台」导航图标（或侧栏内「连接管理」）可收起连接栏，再点一次恢复；手动收起状态记在 `layout.store` 的 `explorerHidden`（持久化），切到其他页面再点「工作台」会重新展开。

### 4.4 工作区与欢迎页（`WorkspaceArea.tsx`）
- 欢迎页重构：品牌图标 60px 直接展示（去掉外层白色圆角瓦片）+ 品牌光晕 + 柔和投影；标题 30px 紧字距；能力标签胶囊（SQL / Redis / MongoDB / SSH / Docker）；2×2 行动卡片（品牌 / 紫 / 琥珀 / 青四色底块，悬浮上抬 + 箭头显现）；最近连接改为 2xl 胶囊卡片，悬浮抬升。

### 4.5 SQL 工作区（`SqlWorkspace.tsx`）
- 编辑器容器与结果面板圆角提升至 20 / 22px；结果空状态改为 48px 色块图标 + 主标题 + 提示两行。

### 4.6 AI 面板（`AiPanel.tsx` / `AiMessage.tsx`）
- 头部 14px 标题 + 底部细分割线；消息区间距 20px。
- 空状态：56px 发光图标、标题/说明，新增三条**可点击建议胶囊**（Copilot / Agent 各三组，点击填入输入框）。
- 输入框：白底 22px 圆角卡片，聚焦品牌描边 + 4px 柔光环 + 悬浮阴影；发送按钮为 32px 品牌圆钮，纸飞机图标 16px（14px 描边包围盒在圆内四边等距 9px，视觉居中）。
- 用户消息：18px 圆角、细描边、柔和卡片阴影。

### 4.7 状态指示（原 `StatusBar.tsx` 已移除）
- 原底部状态栏左右两块（「● 应用就绪 · 本地直连」胶囊、`Ctrl K 命令面板 | OpsWharf v0.1.0 · win32`）整体删除，组件文件同步移除。
- 「应用就绪」绿灯迁到连接栏：每个连接名后的圆点已连接时变绿（见 4.3）；「本地直连」文案迁到连接栏副标题（见 4.3）。

### 4.8 其他页面
- 仪表盘空状态色块升级；DashboardCard 圆角 20 + `surface-hover` 悬浮。
- 设置页 Section 20px 圆角、40px 图标瓦片、Row 内距与悬浮柔化。
- 定时任务：任务列表 20px 圆角、任务项 2xl 圆角与选中柔底、详情标题 15px、元信息行改柔面 2xl。
- 发布中心：侧栏改 20px 圆角卡片、12px 品牌瓦片头、列表项 13px 圆角选中态；空状态改为居中卡片。
- 批量升级 20 个组件文件中的旧式 8px 圆角面板卡片 → 16–24px 圆角（含柔面容器），并统一 4 个发布中心旧弹窗为 28px 圆角 + `shadow-pop`。

### 4.9 窗口抬头（`TitleBar.tsx`）
- 主进程：`BrowserWindow` 在 Windows 上启用 `titleBarStyle: 'hidden'` + `titleBarOverlay`（高 32px，浅色 `#f2f0ec / #2f2b26`），`backgroundColor` 改为画布色 `#f2f0ec`，窗口延伸到顶部。
- 渲染层：`components/layout/TitleBar.tsx` 高 32px（`h-8`），整条为拖拽区（`.app-drag` → `-webkit-app-region: drag`）；左侧为 16px 应用图标 + `OpsWharf` + 细分隔符 + 当前页名（含子分区时显示「页面 · 分区」），右侧用 `padding-right: calc(100vw - env(titlebar-area-x) - env(titlebar-area-width) + 10px)` 精确让出原生最小化/最大化/关闭按钮；其余元素如需交互需加 `.app-no-drag`。
- 主题联动：新增 IPC `app:setTitleBarTheme`（`shared/api.ts` → `preload/index.ts` → `main/controllers/app.controller.ts`），`applyAppearance()` 每次应用外观时调用，主进程通过 `win.setTitleBarOverlay()` 同步切换按钮浮层配色（深色 `#111110 / #f3f1ec`）；非 Windows 或测试环境安全跳过。**主题扩散切换（`applyThemeWithTransition`）期间** `applyAppearance()` 不立即推送（`.theme-transitioning` 标记），改由过渡逻辑按缓动曲线反求圆形扩散波扫到右上角窗口按钮区的时刻再调用 `syncTitleBarTheme()`（结束时兜底同步一次），避免原生按钮浮层不参与 View Transition 导致右上角先于扩散波变色。

---

## 5. 交互规范

| 交互 | 表现 |
| --- | --- |
| 视图切换 | 300ms 进场（淡入 + 8px 上浮 + 0.994 缩放） |
| 卡片 / 行动卡悬浮 | 上抬 2px、阴影加深、描边加深；欢迎页箭头从右侧淡入 |
| 按钮 / 图标按钮按下 | 0.97 / 0.92 缩放 + 弹性过渡 |
| 导航项 | 悬浮浅底、按下微缩、选中品牌柔底胶囊（浅色 10% 品牌混白 / 深色 22% 品牌半透明）；当前视图再次点击「工作台」可收起/展开连接面板 |
| 连接面板 | 再次点击当前「工作台」图标收起连接栏（`explorerHidden=true`），工作区占满主列；再点恢复；窄宽下恢复时自动收起 AI 面板让位 |
| 焦点可见 | 2px 品牌色 ring；输入类用 3.5–4px 柔光环 |
| AI 建议胶囊 | 悬浮品牌柔底 + 上抬 1px，点击填入输入框 |
| 弹窗 / 命令面板 | 遮罩高斯模糊 + 面板 pop-in 弹性动画 |
| 主题切换 | 保留原点击原点圆形扩散动画与本地持久化；窗口抬头与系统窗口按钮配色同步切换 |
| 窗口抬头 | 拖拽空白区移动窗口、双击最大化/还原、右上按钮触发 Windows 贴靠布局（均为系统原生行为） |

---

## 6. 涉及文件

- `src/renderer/src/styles.css`（tokens、组件类、动效）
- `src/renderer/src/App.tsx`
- `src/renderer/src/components/layout/IconRail.tsx`、`AiDrawer.tsx`、`TitleBar.tsx`（新增）；`StatusBar.tsx` 已移除
- `src/main/index.ts`（Windows 无边框标题栏 + 浮层按钮）、`src/main/controllers/app.controller.ts`（`app:setTitleBarTheme`）、`src/preload/index.ts`、`src/shared/api.ts`
- `src/renderer/src/components/sidebar/ConnectionTree.tsx`
- `src/renderer/src/components/workspace/WorkspaceArea.tsx`、`SqlWorkspace.tsx`
- `src/renderer/src/components/ai/AiPanel.tsx`、`AiMessage.tsx`
- `src/renderer/src/components/settings/SettingsView.tsx`
- `src/renderer/src/components/scheduled/ScheduledView.tsx`
- `src/renderer/src/components/dashboard/DashboardView.tsx`、`DashboardCard.tsx`
- `src/renderer/src/components/releases/ReleaseCenterView.tsx`
- `src/renderer/src/stores/settings.store.ts`、`src/renderer/src/lib/preferences.ts`（新增暖橙强调色）
- 20 个组件的面板圆角批量升级（fault / infra / knowledge / maintenance / insights / runbooks / workspace 等）

---

## 7. 验证

- `npm run typecheck` 通过
- `npm test`：154 个测试文件通过 / 1280 个用例通过（10 文件、64 用例为需真实环境的跳过项）
- `npm run build` 通过（renderer 产物正常生成）
- 运行态截图核对：工作台、设置、定时任务、告警、仪表盘、命令面板均符合上述规范
- 窗口抬头实机核对：浅色 / 深色两套模式下抬头底色与原生窗口按钮浮层配色一致，切换主题即时同步；最大化与还原尺寸下面板布局无错位