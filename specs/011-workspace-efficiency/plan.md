# 011 技术方案

## 分层与文件

| 层 | 文件 | 职责 |
|---|---|---|
| Shared | `src/shared/api.ts` | 分组、导入导出、批量、结果导出类型与 `DesktopApi` |
| Pure | `src/main/services/connection-io.ts` | 连接导出脱敏、导入解析与校验 |
| Service | `src/main/services/connection.service.ts` | 分组字段、导入导出对话框 |
| Service | `src/main/services/query.service.ts` | 批量只读查询、CSV/JSON/全部结果导出 |
| Service | `src/main/services/ssh.service.ts` | 批量主机指标 |
| Controller | `connection/query/ssh.controller.ts` | 新增 6 个通道 |
| Store | `workspace.store.ts` | 多 Tab、重命名、历史持久化 |
| Pure | `src/renderer/src/lib/history.ts` | 历史解析、过滤、上限 |
| View | `WorkspaceArea.tsx` / `SqlWorkspace.tsx` | 重命名、导出、历史面板 |
| View | `ConnectionTree.tsx` / `ConnectionDialog.tsx` | 分组、导入导出入口、批量入口 |
| View | `BatchDialog.tsx`（新增） | 批量 MySQL / SSH 与结果汇总 |

## 关键决策

1. **单击复用、加号新建**：保持原有单击打开习惯，需要并行对比时用 SQL 工具栏「+」复制一个新 Tab。
2. **显示名与连接名分离**：`title` 可重命名，`connectionName` 固定用于写操作二次确认，避免重命名破坏安全校验。
3. **历史放 localStorage**：无需新增 IPC 与磁盘格式；解析容错、条数上限，损坏条目丢弃。搜索在渲染层纯函数完成。
4. **导出统一走主进程**：沿用保存对话框；CSV 保留 BOM，JSON 使用对象数组；全部结果使用 `datasets` 数组。
5. **批量只读守卫前置**：`assertReadOnlySql` 在任何连接建立前执行，写语句整批拒绝；单台失败只标记该项。
6. **分组兜底**：`group` 为空继续按 env 展示，旧数据零迁移；自定义分组按名称排序。
7. **导入白名单字段**：解析时重新构造对象，不复制 id / password / privateKey；四元组去重避免重复导入。

## 变更点

- `ConnectionSummary` / `ConnectionInput` 新增 `group`；`StoredConnection.group?`。
- 新增 `query:batch`、`query:exportResult`、`query:exportAll`、`ssh:batchMetrics`、`connections:exportConfig`、`connections:importConfig`。
- `workspace.store` 的 `openSqlTab` 增加 `forceNew`，新增 `duplicateSqlTab` / `renameTab` / `clearHistory`；历史改为全局持久化。
- `SqlWorkspace` 改用 `connectionName` 做写确认；历史面板新增搜索与清空；导出拆为 CSV / JSON。
- `WorkspaceArea` 支持双击重命名与全部结果导出。

## 验证

```bash
npm run typecheck
npm test
npm run build
```

手工 P4-13 至 P4-16，另加：

1. 重命名 Tab 后执行 UPDATE，确认框要求输入连接名而非 Tab 名。
2. 关闭其中一个同连接 Tab，另一个结果仍在。
3. 导出全部结果 JSON，检查 datasets 与 Tab 名一致。
4. 导出连接配置后检查文件无密码 / 私钥；再导入到空环境，重复导入应跳过。
5. 批量框输入 UPDATE，确认无任何主机连接产生。

## 风险

- 本地历史在开发与打包环境不同源，不互通。
- 批量串行执行耗时随主机数线性增长。
- 导入不恢复凭据，使用者需逐条补密码。
