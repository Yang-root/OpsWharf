# 102 实施计划

1. `shared/contracts/ai.ts`：将 `AiWorkspaceContext` 扩展为 sql / mongodb / redis 联合类型。
2. `main/ai/copilot.ts`：仅 SQL 上下文构建表结构；Mongo/Redis 保持连接元数据与本地知识库范围。
3. `main/ai/copilot-prompt.ts`：按上下文类型组装当前上下文、专用只读规则与输出要求；Mongo/Redis 不输出 SQL 规范/防猜字段规则，所有上下文文本脱敏截断。
4. `renderer/stores/workspace.store.ts`：为 `RedisTab` 增加只读 Copilot 上下文快照与 `updateRedisContext`，初始化时带默认快照。
5. `renderer/components/workspace/RedisWorkspace.tsx`：同步 db、pattern、命令输入、选中键类型/TTL 与错误到 store。
6. `renderer/components/ai/AiPanel.tsx`：按当前标签组装上下文、更新标签/快捷问题/发送提醒；非 SQL 上下文不触发 SQL 建议执行。
7. `renderer/stores/ai.store.ts`：为消息记录上下文类型，非 SQL 上下文不解析 SQL 建议/不自动执行。
8. 补充 `copilot-prompt.test.ts`、`copilot-schema`/`copilot` 相关测试与前端上下文组装测试；运行类型检查、隔离构建、全量非集成测试并归档报告。
