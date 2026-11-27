# 003 技术方案

## 分层

| 层 | 文件 | 职责 |
|---|---|---|
| Model | `main/connectors/mysql.connector.ts` | 查询执行、结果归一化、错误映射 |
| Model | `main/services/sql-guard.ts` | 只读语句校验 |
| Controller | `main/services/query.service.ts` | 取连接、解密、校验、执行 |
| Controller | `main/controllers/query.controller.ts` | `query:run`、`query:exportCsv` |
| View | `renderer/src/views/sql/*` | 编辑器、工具栏、结果表格 |
| View | `renderer/src/stores/workspace.store.ts` | Tab、历史、执行状态 |

## 依赖

- `codemirror`、`@codemirror/lang-sql`、`@codemirror/theme-one-dark`：编辑器与 SQL 高亮。
- 导出使用 Node `fs/promises` + `dialog.showSaveDialog`，不引第三方库。

## 关键决策

1. **编辑器按 Tab 隔离**：SqlEditor 以 tab.id 作为 key，切换 Tab 时通过 value 同步，不共享 EditorView。
2. **结果用数组而非对象**：mysql2 `rowsAsArray: true`，避免同名列覆盖，列顺序与 `fields` 一致。
3. **值归一化**：Buffer → 十六进制字符串，Date → ISO，BigInt → 字符串，保证 IPC 可序列化。
4. **历史仅内存**：P1 不持久化，重启即清空。
5. **CSV 带 BOM**：Excel 打开中文不乱码。

## 风险

- CodeMirror 样式与暗色主题冲突：在 oneDark 之后追加自定义 theme 覆盖背景与高度。
