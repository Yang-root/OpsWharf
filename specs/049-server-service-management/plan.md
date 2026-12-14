# 049 实施计划

1. 共享类型：在 `shared/api.ts` 增加服务状态、日志、动作预览与执行类型。
2. SSH 连接器：导出 `execSshCommand`，返回 stdout/stderr/exitCode，带超时。
3. 服务模型：参数校验、固定命令构造、systemd 输出解析、端口/进程解析。（`service.model.ts`）
4. 服务层：状态查询、日志读取、动作预览/执行、生产确认、审计。（`service.service.ts`）
5. IPC/Preload：新增 `service:*` 通道与 `window.api.service`。
6. Agent 工具：`ops_service_status` / `ops_service_logs` 只读，`ops_service_action` 强制审批。
7. 界面：SSH 工具栏新增「服务」按钮与 `SshServicesPanel`，展示状态、日志、动作确认。
8. 测试：模型单测、D2 SSH 只读集成、构建回归。
