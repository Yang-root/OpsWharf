# 136 实施计划（136-agent-host-profile）

## 1. 方案

沿用 118 的只读 SSH 模板采集模式与分层：Tool → Service（校验/缓存/单飞）→ Connector（建连/执行模板）→ Python 只读模板；新增共享契约与 TS 归一化/脱敏模型。

```text
ops_host_profile / ops_host_profile_find
  → tools/host-profile.tools.ts（assertInScope、修订/取消校验、guarded 只读审计）
  → services/host-profile.service.ts（resolveSshTarget、deployTargetRevision 指纹、TTL/LRU/单飞/并发上限）
  → services/host-profile.model.ts（入参校验、字段白名单、脱敏截断、端口关联、find 过滤）
  → connectors/host-profile.connector.ts（单 ssh2.Client、20s AbortController、固定 python 模板）
  → connectors/host-profile.py（10 类维度只读采集、固定命令白名单、JSON ≤64 KiB）
```

## 2. 关键设计

- 缓存键：`connectionId`；缓存条目含 `targetFingerprint = deployTargetRevision(connection)`、`targetRevision = connection.updatedAt`、`collectedAt`、`expiresAt`、完整归一化 `HostProfileData`。
- 单飞：同一 `connectionId + targetFingerprint` 的在途请求共享同一个 Promise；并发在途数上限 2。单个调用方取消时仅该调用方以 `AbortError` 结束，底层采集可继续并写缓存（与 118 类似）。
- 缓存始终保存全部 10 类完整画像；`sections` 仅在返回时过滤，避免不同过滤组合重复采集。
- 输出校验：连接器要求单行 JSON、≤64 KiB、非截断；模型逐字段白名单归一化，并对文本做 `sshEvidence` + 控制字符清理 + 长度截断。
- `find`：先从画像推导 `portMappings`，再按 `port/service/application/text` 过滤；返回匹配的端口映射、服务、应用、容器、数据库摘要与一行 `summary`。
- 提示词：`cross-module.ts` 增加主机/端口/服务/应用/环境意图的只读画像提示，明确画像不可信、需按修订刷新。

## 3. 文件影响清单

### 新增

- `apps/desktop/src/shared/contracts/host-profile.ts`
- `apps/desktop/src/main/connectors/host-profile.py`
- `apps/desktop/src/main/connectors/host-profile.connector.ts`
- `apps/desktop/src/main/services/host-profile.model.ts`
- `apps/desktop/src/main/services/host-profile.service.ts`
- `apps/desktop/src/main/ai/mcp/tools/host-profile.tools.ts`
- 测试：`services/host-profile.model.test.ts`、`services/host-profile.service.test.ts`、`ai/mcp/host-profile-tool.test.ts`
- `specs/136-agent-host-profile/{spec,plan,tasks,test-report}.md`

### 修改

- `apps/desktop/src/shared/api.ts`：导出 `./contracts/host-profile`。
- `apps/desktop/src/main/ai/mcp/registry.ts`：追加 `hostProfile` 领域工厂与 `ops_host_profile`、`ops_host_profile_find` 至 `EXPECTED_TOOL_ORDER` 末尾（总 130）。
- `apps/desktop/src/main/ai/mcp/registry.test.ts`：领域计数与工具总数 130。
- `apps/desktop/src/main/ai/mcp/tool-contract.test.ts` 与快照：末段追加两个只读工具（既有 128 项不变）。
- `apps/desktop/src/main/ai/cross-module.ts` 及测试：新增画像只读提示（如现有测试断言受影响则补断言）。
- `docs/规格验收索引.md`、`docs/架构调整方案.md`：登记 136。

## 4. 验证策略

- `npm run typecheck`
- 136 专项：模型/服务/工具测试
- registry/tool-contract 快照测试
- 全量非集成 Vitest
- 隔离构建 + 现有冒烟（导航等，确保工具注册/页面不回归）
- 真机待联调：Linux 实机采集、缺组件主机降级、权限不足目录、长时刷新与缓存命中；本环境仅用 Mock SSH 探针和本地单元测试验证。

## 5. 已确认取舍

- 不新增 UI/IPC；不落盘缓存。
- 画像不是实时监测：指标趋势仍用 118。
- `databases` 仅根据端口/进程/服务/容器摘要推断，不主动连库、不读取凭据。
- 证书只读公共证书文件（跳过 `key`/私钥文件与系统 CA 大目录），最多 10 个。
