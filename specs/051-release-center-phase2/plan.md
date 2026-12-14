# 051 实施计划

## 分层

| 层 | 文件 | 内容 |
|---|---|---|
| 共享契约 | `src/shared/api.ts` | 发布应用/记录字段、冻结窗口、晋升、Webhook 类型与 IPC 声明 |
| 模型 | `src/main/services/release.model.ts` | 布尔开关归一、冻结窗口校验与匹配、晋升方向校验、Webhook 端口校验 |
| 仓储 | `src/main/models/release.repository.ts` | 旧记录补默认值、冻结窗口/Webhook 配置/日志原子读写 |
| 服务 | `src/main/services/release.service.ts` | 晋升目标与预检、自动回滚、冻结双重校验、触发来源 |
| Webhook | `src/main/services/release.webhook.ts` | 回环 HTTP 服务、令牌比对、发布触发、日志、生命周期 |
| 控制器 | `src/main/controllers/release.controller.ts` | 新 IPC 注册与 Webhook 启动/关闭 |
| 桥接 | `src/preload/index.ts` | `window.api.releases` 新方法 |
| Agent | `src/main/ai/mcp/tools.ts` | `ops_release_promote` 写工具、只读摘要扩展 |
| 界面 | `src/renderer/src/components/releases/ReleaseCenterView.tsx` | 应用开关、晋升、冻结窗口、CI/CD 弹窗、历史标记 |

## 关键决策

- **晋升配对**：用应用名称作为发布链键（同一环境同名已禁止），方向由环境等级 local=0 / test=1 / prod=2 决定，只允许升高。
- **晋升制品**：只晋升镜像 tag；目标应用使用自己的 Compose、环境变量与健康检查重新预检。
- **自动回滚**：在 `finalizeRelease` 落盘 failed 后触发；`rollbackOf` 非空的记录不触发，防止递归；失败只追加消息。
- **冻结窗口**：存本地时区的星期与 HH:mm；`start > end` 视为跨午夜，星期按窗口开始日计；prepare/execute 双校验。
- **Webhook**：配置与令牌持久化，请求时读取最新配置；只监听 127.0.0.1；同步等待 `waitForRelease` 后返回；生产必须 `webhookProd`。
- **审计**：发布记录新增 `trigger`，自动回滚 `trigger='auto'`；Webhook 触发写发布记录 + Webhook 日志 + 发布审计（args.trigger）。

## 测试

- `release.model.test.ts`：冻结窗口匹配（普通/跨午夜/停用）、窗口参数校验、晋升方向。
- `release.repository.test.ts`：旧记录默认值、冻结窗口与 Webhook 配置读写、日志裁剪。
- `release.service.test.ts`：晋升成功/拒绝、自动回滚触发与关闭、冻结拦截。
- `release.webhook.test.ts`：令牌鉴权、未启用、生产未授权、正常触发与日志（mock service）。
- D3 集成：`local → test` 晋升、失败自动回滚；冻结窗口对真机发布拦截。
- 全量：`npm run test`、`npm run typecheck`、`npm run build`。
