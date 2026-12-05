# 017 任务清单

- [x] T1 共享契约：对象类型、三个 IPC 入参、`DesktopApi.sqlObjects`。
- [x] T2 连接器元数据：MySQL / PostgreSQL 命名空间、表、列查询与映射。
- [x] T3 主进程服务与控制器：连接类型校验、密码解密、参数化查询、错误转换、IPC 注册。
- [x] T4 preload 暴露 `sqlObjects` 三个方法。
- [x] T5 生成 SQL 工具：方言标识符转义、`buildSelectSql`，并补单元测试。
- [x] T6 对象浏览器组件：抽屉、命名空间、搜索、表/列、加载/错误/空状态、生成查询。
- [x] T7 SQL 工作区接入：「对象」按钮、抽屉开关、写入编辑器并提示。
- [x] T8 验证与文档：typecheck / test / build 通过，更新路线图状态。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：145 passed / 19 skipped（新增 sql-objects 5 条）。
- [x] `npm run build` 通过（main / preload / renderer）。
- [ ] 真实 MySQL / PostgreSQL 手工验收（P5.2-11 至 P5.2-18，待测试库后执行）。
