# 046 技术方案

> 关联：[spec.md](./spec.md)

## 1. 方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A 复用现有执行底座 | 事件 / 证据 / 授权 / 恢复都在主进程编排；重启复用 045 `docker.service.prepareAction / executeAction`，诊断复用 022 与 `ssh.connector` | 不新增远程通道；命令白名单、对象复核、审批与审计全部复用；边际风险最低 | 恢复动作受 045 白名单限制（首期只有 restart，符合 spec） | **采用** |
| B 新建独立的恢复执行器 | 为故障处理单独实现 SSH 命令、审批与审计 | 逻辑独立 | 重复实现两阶段审批、对象复核与命令白名单，扩大攻击面 | 否决 |
| C 交给 Agent 自主决策执行 | 由模型根据证据决定动作并调用工具 | 灵活 | 与「人类在环」「动作白名单」冲突；不可稳定验收 | 否决 |

选择 A 的关键理由：046 的价值在「事件闭环与授权等级」，不在新的执行通道。045 已经把容器动作、预览、对象复核和审计做扎实，直接复用能把首期范围控制在事件编排与验证上。

## 2. 目录影响

| 层 | 文件 | 改动 |
|---|---|---|
| Shared | `shared/api.ts` | 新增 Fault 类型、IPC 参数与 `FaultEventPush` |
| Preload | `preload/index.ts` | 暴露 `fault:*`，订阅 `fault:event` |
| Main Model（新） | `main/services/fault.model.ts` | 纯函数：状态机、策略边界、冷却与每日计数、证据判定、哈希 |
| Main Service（新） | `main/services/fault.service.ts` | 事件生命周期、诊断编排、恢复预览 / 执行、验证与转人工 |
| Main Service（新） | `main/services/fault-monitor.ts` | 应用在线时的健康观察循环与事件去重 |
| Main Repository（新） | `main/models/fault.repository.ts` | `fault-events.json` / `fault-policies.json` 原子写、上限与启动中断恢复 |
| Main Controller（新） | `main/controllers/fault.controller.ts` | 注册 IPC 与事件广播 |
| Main Entry | `main/index.ts` | 注册 controller 与观察任务生命周期 |
| AI | `main/ai/mcp/tools.ts` | 新增 `ops_fault_list` / `ops_fault_detail` / `ops_fault_recover` |
| View（新） | `renderer/src/components/fault/FaultWorkspace.tsx` | 事件列表、详情、策略管理、恢复预览 |
| View（新） | `renderer/src/stores/fault.store.ts` | 事件、策略、推送订阅与选中状态 |
| View | `renderer/src/components/layout/*`、`App.tsx` | 左侧图标栏新增「故障处理」入口与视图路由 |
| View | `renderer/src/components/workspace/DockerWorkspace.tsx` | 容器行「发起故障处理」入口 |
| View | 部署历史详情 | 健康失败时「发起故障处理」入口 |
| 测试（新） | `fault.model.test.ts`、`fault.repository.test.ts`、`fault.service.test.ts`、`fault-tool.test.ts` | 状态机、策略边界、拒绝路径、Agent scope |
| 集成（新） | `fault.service.integration.test.ts` | 复用 D3（`127.0.0.1:22023`）覆盖事件 → 重启 → 验证 |

依赖方向不变：View → Controller → Service →（docker.service / diagnosis.service / ssh.connector / repository）。`fault.service` 不直接构造 shell 命令，重启只调用 045 的容器动作入口。

## 3. 事件状态机

```text
open ──diagnose──▶ diagnosing ──▶ waiting-confirm ──execute──▶ recovering ──▶ verifying
  │                                   │                            │              │
  │                                   └──────── stop ──────────────┴──────────────┴──▶ stopped
  │                                                                                ├──▶ recovered
  │                                                                                └──▶ failed
  └── 应用重启 / 进程中断 ──▶ interrupted
```

- 终态：`recovered` / `failed` / `stopped` / `interrupted`，不可再执行恢复。
- `waiting-confirm` 只在 L2 出现；L3 由策略直接进入 `recovering`。
- 任一阶段采集失败不阻断诊断，但「证据不足」是自动修复的硬性拒绝条件。
- 状态迁移集中写在 `fault.model.ts`，Service 只按纯函数返回的迁移结果落库与推送。

## 4. 证据采集与判定

| 证据 | 来源 | 关键内容 |
|---|---|---|
| 容器状态 | 045 `docker.connector` | state、status、重启次数、退出码、镜像、项目 / 服务 |
| 容器日志 | 045 `docker logs --tail 200` | 尾部 200 行，展示截断为 8 KB |
| 主机指标 | 022 / `ssh.connector` | CPU、内存、磁盘、负载 |
| 磁盘空间 | `df -kP` | 可用空间低于 1 GB 或使用率 >90% 记发现 |
| 近期部署 | `deploy.repository` | 同项目最近 5 条，30 分钟内优先 |
| 诊断剧本（可选） | 022 `host-resource` | 复用现有只读步骤与分级规则 |

确定性规则（`fault.model.ts`）：

- 容器反复退出：重启次数 ≥3 或退出码非 0。
- 服务不可访问：容器非 running，或健康探针失败。
- 磁盘空间不足：可用 <1 GB 或使用率 >90%。
- 内存压力：可用内存 <10%。
- 近期变更：30 分钟内存在同项目部署记录。

输出分三类：`confirmed`（直接来自证据）、`suspected`（规则推断）、`pending`（需要下一步验证）。采集失败 / 权限不足单独记录，不参与「正常」判定。

## 5. 授权与恢复

| 等级 | 触发 | 行为 |
|---|---|---|
| L1 只诊断 | 用户选择或证据不足 | 只采集与判定，不生成预览 |
| L2 确认后修复 | 手动发起 / 部署失败发起 | `prepareRecover` 生成 60 秒预览（含证据哈希），用户确认后执行一次 |
| L3 预授权自动修复 | 观察任务连续失败且策略允许 | 主进程内部完成 preview → execute，写 `autoRecovered=true` 与策略 ID |
| L4 停止转人工 | 证据不足、超限、冷却、验证失败 | 写 `stopped` / `failed` 与转人工说明 |

执行细节：

- `prepareRecover` 先校验事件状态、scope、策略目标、冷却与当日次数，再调用 045 `docker.service.prepareAction(connectionId, containerId, 'restart')` 生成底层预览；Fault 预览保存底层 `previewId` 与证据哈希。
- `executeRecover` 复核 Fault 预览有效期 / 哈希 / 生产连接名，再调用 045 `executeAction`；045 执行前会重新读取容器并核对 ID 与名称。
- L3 自动路径不经过 UI，但必须满足：事件来自 `monitor`、策略 `autoRecover=true`、目标在策略列表内、非有状态容器、冷却与次数通过、生产连接已记录确认时间。
- 单事件最多 1 次恢复；无论成功失败都不在同一事件内重试，避免循环重启。
- 每日次数按自然日统计，写入策略文件；应用重启保留计数。

## 6. 验证与转人工

- 验证复用 045 的健康逻辑：容器 healthcheck 状态或 HTTP 探针；观察窗口默认 60 秒，轮询默认 3 秒。
- 结果映射：
  - 窗口内通过 → `recovered`
  - 窗口结束未通过 → `failed`（不是 `cancelled`）
  - 执行中断 / 应用退出 → `interrupted`
  - 用户主动停止或策略拒绝 → `stopped`
- 只有 `recovered` 可以显示「已恢复」；命令成功但验证失败显示「重启完成 · 验证未通过」。
- 转人工信息包含：事件时间线、已执行动作、验证结果、证据缺口、建议下一步。
- 首期不推送外部通知，只在事件详情与列表展示。

## 7. 健康观察与去重

- `fault-monitor.ts` 在主进程启动后按策略间隔运行；应用退出时停止。
- 每次探测复用 045 的健康判定；连续失败达到阈值才建立事件。
- 去重键：`connectionId + containerId + status not terminal`；已有未结束事件时只更新证据与时间，不重复建立。
- 冷却从**上一次实际执行恢复**开始计算，不是从事件建立开始。
- 探针失败、连接断开、权限不足都算失败次数，但事件中标记为「证据缺口」。

## 8. 持久化

- `fault-events.json`：最多 200 条，优先保留未结束事件；超出时删除最旧的终态事件。
- `fault-policies.json`：每连接 1 条；目标容器最多 20 个；保存 `usedToday` 与 `lastTriggeredAt`。
- 启动时将执行中状态改为 `interrupted`，时间线补一条中断说明。
- 日志证据只保留尾部 8 KB；事件不保存凭据、环境变量值与完整日志。
- 与 045 事件的关联通过可选 `deployId`，不复制部署全文。

## 9. 权限与安全

- 恢复动作白名单只有 `restart`；`docker.service` 入口统一拒绝其他动作，Fault 层不得绕过。
- 每次执行前复核容器对象；ID / 名称 / 项目变化即终止并转人工。
- 预授权自动恢复的硬约束：显式目标、非有状态、冷却、每日上限、生产确认记录、单事件一次。
- 有状态判定：存在命名卷 / 绑定挂载，或镜像名命中 `mysql` / `postgres` / `redis` / `mongo` / `mariadb` 时提示高风险并禁止预授权。
- 证据采集失败不等同健康；证据不足时 L3 直接降级为 L4。
- 生产环境保存策略与手动恢复都必须输入连接名，复用 009 / 044 的确认规则。
- Agent 工具 `kind='execute'` 强制 `ask`；scope、策略、冷却与事件状态都在主进程校验，不依赖提示词。
- 审计来源 `fault`，记录连接、事件、策略、预览哈希、审批、动作、验证与转人工原因。

## 10. 测试策略

- `fault.model.test.ts`：状态机终态、冷却与每日计数、有状态判定、证据规则、哈希稳定性。
- `fault.repository.test.ts`：200 条裁剪、策略按连接唯一、启动中断恢复、计数跨重启保留。
- `fault.service.test.ts`：scope 外、非 SSH、无健康信号、策略目标外、冷却 / 上限、预览过期、哈希不一致、终态拒绝、采集失败不判正常。
- `fault-tool.test.ts`：只读工具直接返回；恢复工具审批拒绝 / scope 外不执行。
- D3 集成：事件建立 → 证据采集 → 重启 → 验证通过；构造验证失败与中断场景。
- 回归：`typecheck` / `build` / `test`，并确认 044 / 045 / 022 / 019 / 021 不退化。

## 11. 风险与应对

| 风险 | 应对 |
|---|---|
| 健康信号缺失导致误观察 | 保存策略时拒绝无 healthcheck 且未配置 HTTP 探针的容器 |
| 有状态容器被误判 | 显式声明 + 挂载 / 镜像启发式；预授权禁止；预览高风险提示 |
| 自动恢复失控 | 单事件一次、冷却、每日上限、生产默认关闭、随时停用策略 |
| 验证窗口过短 | 默认 60 秒、可配 10 秒–10 分钟；窗口结束未通过即失败 |
| 应用退出漏检 | 明示在线条件；事件标 `interrupted`；后续由 BASE-07 补齐 |
| 证据采集阻塞 | 每项证据独立超时；失败记录不阻断其他证据 |
| 事件与部署关联缺失 | `deployId` 可选；无关联时证据中标明来源 |
| 观察任务频繁探测 | 间隔下限 30 秒；单连接串行探测；失败日志限频 |
