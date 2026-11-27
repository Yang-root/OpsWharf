# 004 任务清单

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 共享契约 | `shared/api.ts` 增加 Redis 类型与 `DesktopApi.redis` | 完成 |
| T2 | 只读命令校验 | 白名单、参数上限、危险字符与危险命令全部拒绝 | 完成（7 组单测通过） |
| T3 | Redis 连接器 | overview / scan / inspect / command 可用，错误中文映射 | 完成 |
| T4 | Redis 服务与 IPC | 连接校验、解密、`redis:*` 通道注册、preload 暴露 | 完成 |
| T5 | 连接管理支持 Redis | 表单类型/端口切换，测试连接可用，用户名可空 | 完成 |
| T6 | 工作区 Tab 扩展 | Redis Tab 打开、复用、关闭，SQL 行为不回归 | 完成 |
| T7 | Redis 界面 | 库切换、键列表、详情、控制台、错误与截断提示 | 完成（待手工验收） |
| T8 | 测试与验收 | 单测、集成测试、typecheck、build 通过 | 完成（自动/集成通过，UI 待验收） |
