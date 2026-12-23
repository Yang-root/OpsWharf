# 114 实施方案

1. 将权限描述从 AiGovernancePopover 提取到 shared，治理模型与 MCP 注册契约核对，补上审批返回后的统一复核。
2. 在原有 ai/audit、audit-export 和 ai.controller 中增加标准化、统计与 IPC。治理弹窗展示本地告警，复用原 CSV 导出。
3. 在现有连接表单提供本地轮换，连接服务复用 expectedUpdatedAt、updateSecrets 与失败回退。仅完整替换时清除未提供的认证项。
4. 通过 Agent 入口、MCP 和 deployment-lock 做本进程限流。拒绝超限，不缓存待重放的写请求。
5. 运行隔离构建、非集成全量、桌面和模块冒烟，整理验收映射、操作手册和共享服务核对。

风险包括过严限流误拦截、历史审计缺字段、轮换期间旧凭据仍被使用。保留旧数据兼容、明确拒绝原因和恢复方式。
