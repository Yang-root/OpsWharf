# 002 技术方案

## 分层

| 层 | 文件 | 职责 |
|---|---|---|
| Model | `main/models/connection.repository.ts` | `connections.json` 读写、原子落盘 |
| Model | `main/models/secret.store.ts` | safeStorage 加解密、`secrets.json` 读写 |
| Model | `main/connectors/mysql.connector.ts` | mysql2 测试连接与错误映射 |
| Controller | `main/services/connection.service.ts` | 校验、增删改、测试编排 |
| Controller | `main/controllers/connection.controller.ts` | IPC 注册 |
| View | `renderer/src/components/sidebar/*` | 树、弹窗、交互 |

## 依赖

- `mysql2`：纯 JS，支持 Promise API 与 connectTimeout。

## 关键决策

1. **JSON 存储**：连接数量小，避免 better-sqlite3 原生编译；Repository 接口预留迁移空间。
2. **密码不落前端**：编辑时密码框为空，提交空值表示保持原密码。
3. **错误映射在 connector 层**：把 `ER_ACCESS_DENIED_ERROR` 等转成中文，避免堆栈外泄。
4. **ID 由主进程生成**：`crypto.randomUUID()`，渲染层不可指定。

## 风险

- safeStorage 在无密钥环的 Linux 环境不可用：保存密码时报错并提示，不静默降级。
