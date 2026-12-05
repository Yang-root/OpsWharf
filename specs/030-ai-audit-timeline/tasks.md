# 030 任务清单

- [x] T1 spec 与任务清单：`specs/030-ai-audit-timeline/`。
- [x] T2 共享契约：`AiAuditRecord`、`AiAuditQueryInput`、`DesktopApi.ai.audit`。
- [x] T3 主进程：会话 ID 写入审计、`selectAuditEntries`、`listAiAudit`、控制器与 preload。
- [x] T4 消息时间戳：`AiMessage.at` 创建、持久化与兼容读取。
- [x] T5 时间线模型：`ai-timeline.ts` 合并、排序、关键字与审计筛选。
- [x] T6 审计浮层：时间线 / 审计双 Tab、筛选、刷新、导出、入口与互斥。
- [x] T7 单元测试：审计选择、CSV 会话列、时间线合并与筛选。
- [x] T8 验证与文档：typecheck / test / build，更新 014 与 `docs/开发计划.md`。

## 验证记录

- [x] `npm run typecheck` 通过。
- [x] `npm test` 通过：48 passed / 2 skipped 个测试文件、363 passed / 19 skipped；`ai-timeline.test.ts` 5 条，`audit-format.test.ts` 6 条。
- [x] `npm run build` 通过。
- [ ] 手工验收 P5.6-01 至 P5.6-06（待测试环境后执行）。
