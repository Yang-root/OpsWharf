# 103 实施计划

1. 新增 `renderer/lib/sql-highlight.ts`：维护 `mysql/postgres/sqlite` 到 CodeMirror 方言的映射及语义扫描（别名定义/引用、函数调用），供编辑器与测试复用。
2. `components/workspace/SqlEditor.tsx`：
   - 增加 `dialect` 属性，通过 `Compartment` 配置并响应方言变化；
   - 扩展 `HighlightStyle`：对象标识符、引号标识符、函数/内置函数、变量占位符、布尔/NULL、标点、括号、注释、操作符、关键字加粗等；
   - 通过 `ViewPlugin` + `Decoration` 为别名与函数调用补充语义着色，并引用 DBeaver 风格分色（关键词深红、对象青绿、别名紫、数字蓝）。
3. `components/workspace/SqlWorkspace.tsx`：将 `tab.dialect` 传入 `SqlEditor`。
4. `styles.css`：补充浅色/深色 `--cm-*` 变量，保持既有变量兼容。
5. `components/settings/SettingsView.tsx`：更新设置页高亮预览，展示内置函数、布尔、注释等分类。
6. 补充 `sql-highlight.test.ts` 校验方言映射；运行类型检查、隔离构建、全量非集成测试并归档 103 验收报告。
