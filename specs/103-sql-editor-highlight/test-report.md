# 103 SQL 编辑器语法高亮验收

2026-12-19 · [规格](spec.md) · [计划](plan.md) · [任务](tasks.md)

## 结论

SQL 编辑器高亮已按主流编辑器分类补全并按标签页方言解析；类型检查、隔离构建与全量非集成测试通过。

## 实现

- `renderer/lib/sql-highlight.ts`
  - 新增 `mysql/postgres/sqlite` 到 CodeMirror `MySQL/PostgreSQL/SQLite` 方言的映射。
- `renderer/components/workspace/SqlEditor.tsx`
  - 新增 `dialect` 属性，通过 `Compartment` 配置 `sql({ dialect })`，方言变化时重新配置语言；
  - 扩展 `HighlightStyle`：
    - 关键词加粗；
    - 内置函数（`standard(name)`）使用独立 `--cm-builtin`；
    - 引号标识符（`special(string)`）与普通字符串区分，使用 `--cm-quoted-identifier`；
    - 特殊变量/占位符（`special(name)`）使用 `--cm-variable`；
    - 布尔与 `NULL` 使用 `--cm-bool`，与数字区分；
    - 行/块注释斜体使用 `--cm-comment`；
    - 操作符加粗、标点与括号分别使用 `--cm-operator` / `--cm-punctuation` / `--cm-bracket`；
    - 类型、错误标记沿用 `--cm-type` / `--app-danger`。
- `renderer/components/workspace/SqlWorkspace.tsx`
  - 将当前标签 `tab.dialect` 传入 `SqlEditor`。
- `renderer/styles.css`
  - 浅色/深色主题补充 `--cm-builtin`、`--cm-bool`、`--cm-punctuation`、`--cm-bracket`、`--cm-quoted-identifier`、`--cm-variable`，并调整既有 `--cm-*` 配色；原变量名保持兼容。
- `renderer/components/settings/SettingsView.tsx`
  - 设置页高亮预览同步展示关键词加粗、内置函数、引号标识符、操作符、布尔、注释等分类。

## 验证

在 `apps/desktop` 使用本地依赖，隔离构建输出为 `node_modules/.cache/opswharf-103/build`。

| 检查 | 结果 |
|---|---|
| npm run typecheck | 通过 |
| electron-vite build --outDir 隔离目录 | 通过 |
| npx vitest run --exclude '**/*.integration.test.ts' --maxWorkers=3 | 176 个文件、1,425 项全部通过 |
| 定向 sql-highlight 测试 | 6 项通过（方言映射、DBeaver 示例别名识别、隐式别名、CAST/函数、字符串/注释/引号别名排除） |

## 配色修订（2026-12-19，第二轮参考 DBeaver）

反馈「高亮单一」后按 DBeaver 默认浅色配色补充语义分色：

- 关键词改为 DBeaver 深红加粗（`#800000`）；
- 表名/列名等普通标识符改为 DBeaver 青绿色（`#006464`），引号标识符同色；
- 表别名/列别名及其引用改为紫色（`#8e00c6`），通过 `sqlSemanticRanges` 扫描识别 `AS alias`、`FROM/JOIN/UPDATE/INTO` 表别名（含隐式别名与子查询别名）及别名引用，跳过字符串、注释与引号别名；
- 函数调用（如 `COUNT(...)`、`CAST(...)`、`NOW()`）独立着色，避免与关键字混在一起；
- 数字改为蓝色（`#1d4ed8`），字符串绿色，布尔/NULL 玫红，类型琥珀色，操作符/标点为暖深灰；
- 深色主题同步采用关键词珊瑚红、标识符青绿、别名紫、数字蓝、函数橙的分层配色；
- `SqlEditor.tsx` 增加 `ViewPlugin` + `Decoration` 语义着色，方言切换与文档变化时重建；设置页预览同步展示别名色与对象色。

## 配色修订（2026-12-19，第三轮：黑字 + 更丰富分色）

- 浅色主题正文、普通标识符、操作符、标点、括号统一改为纯黑（`#000000`），让语法颜色更突出；
- 高亮色进一步拉开色相：关键词深红（`#800000`）、别名紫（`#8e00c6`）、引号标识符青绿（`#006464`）、函数橙（`#c2410c`）、类型琥珀（`#a16207`）、字符串绿（`#15803d`）、数字蓝（`#1d4ed8`）、布尔玫红（`#be185d`）、变量红（`#dc2626`）、注释灰斜体；
- 深色主题同步改为浅色正文 + 珊瑚红关键词、紫别名、橙函数、黄类型、绿字符串、蓝数字、青绿引号标识符。

## 配色修订（2026-12-19，第四轮：对齐 MySQL Workbench）

按 MySQL Workbench 默认浅色编辑器配色调整：

- 关键词蓝色加粗（`#007fbf`），类型、内置函数、布尔/NULL 同色；
- 普通文字、标识符、别名、操作符、标点、括号全部黑色（`#000000`）；
- 引号标识符与变量占位符暗红（`#993a3e`）；
- 字符串绿色（`#008000`），数字棕橙（`#aa5500`），注释灰色斜体（`#808080`）；
- 深色主题映射为蓝色加粗关键词、浅色正文、暗红引号标识符、绿色字符串、棕橙数字，保持可读性。

## 验证（第二轮补充）

| 检查 | 结果 |
|---|---|
| npm run typecheck | 通过 |
| electron-vite build --outDir 隔离目录 | 通过 |
| 定向 sql-highlight 测试 | 6 项通过（方言映射、DBeaver 示例别名识别、隐式别名、CAST/函数、字符串/注释/引号别名排除） |
| 全量非集成测试 | 176 个文件、1,425 项全部通过 |

## 未覆盖与说明

- 未做真实界面截图走查；高亮效果由 CodeMirror 标签映射与构建验证，配色可在浅色/深色主题下人工确认。
- 不改变编辑器快捷键、补全、格式化、执行链路、只读守卫与 Copilot 上下文。
- 回退：还原 `SqlEditor.tsx`、`SqlWorkspace.tsx`、`styles.css`、`SettingsView.tsx`，删除 `sql-highlight.ts` 与测试即可。
