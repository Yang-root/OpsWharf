# 033 任务清单

- [x] T1 spec 与任务清单（`specs/033-sqlite-readonly/`）
- [x] T2 共享契约：`ConnectionType`、`filePath`、`pickSqliteFile`
- [x] T3 SQLite worker 与连接器：查询、测试、元数据、错误映射
- [x] T4 连接服务与 IPC：校验、测试、文件选择、导入导出
- [x] T5 查询与对象浏览：`runQuery/page`、写拒绝、SQLite 元数据
- [x] T6 渲染层：连接表单、连接树、SQL 工作区、命令面板文案
- [x] T7 AI：`ops_sqlite_query` 与不支持工具的明确拒绝
- [x] T8 测试：连接器纯函数、格式化、契约与回归
- [x] T9 验证与文档：typecheck / test / build；更新 014 与开发计划

## 验证记录

* `npm run typecheck`：通过。
* `npm test`：49 个文件通过、2 个集成文件跳过；379 passed / 19 skipped。
* `npm run build`：通过，主进程输出独立 `sqlite.worker-*.js`，CJS 下按 `import.meta.url` 正确解析。
* `npm run dev`：主进程开发构建同样输出 `sqlite.worker-*.js`，Electron 启动正常（仅沙箱导致的 GPU 缓存告警）。
* 构建产物烟测：SELECT / EXPLAIN 正常；INSERT、ATTACH、PRAGMA 被 authorizer 拒绝；表 / 视图 / 列 / 主键可读；缺失文件与非数据库文件返回中文错误。
