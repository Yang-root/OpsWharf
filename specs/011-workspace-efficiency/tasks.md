# 011 任务清单

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 契约扩展 | 分组、导入导出、结果导出、批量类型；preload 新增 6 个方法 | 完成 |
| T2 | 连接分组与导入导出 | `group` 字段、旧数据兜底、脱敏导出、白名单解析、四元组去重 | 完成（5 项单测） |
| T3 | 结果导出与批量服务 | CSV/JSON/全部结果；批量 MySQL 前置只读守卫；SSH 固定指标 | 完成 |
| T4 | 多 Tab 与重命名 | 单击复用、加号新建、双击重命名、`connectionName` 与显示名分离 | 完成 |
| T5 | 历史持久化 | localStorage 100 条、容错解析、搜索、清空、回填 | 完成（4 项单测） |
| T6 | 界面接入 | SQL 历史/导出、Tab 重命名与全部导出、连接树分组与批量对话框 | 完成（待手工验收） |
| T7 | 验证与归档 | typecheck / test / build；P4-13 至 P4-16；测试报告 | 进行中（自动通过，人工待验收） |

## 依赖与顺序

- T1 → T2/T3 → T4/T5 → T6 → T7。

## 验证记录

- `npm run typecheck`：通过。
- `npm test`：99 passed / 15 skipped；新增 connection-io 5 项、history 4 项。
- `npm run build`：通过（main 132.50 kB / preload 3.48 kB / renderer 2044.00 kB）。
- P4-13 至 P4-16 待集中人工验收。
