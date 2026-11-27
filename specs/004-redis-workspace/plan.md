# 004 技术方案

## 分层

| 层 | 文件 | 职责 |
|---|---|---|
| Model | `main/connectors/redis.connector.ts` | ioredis 适配、SCAN、键详情、命令执行、错误映射 |
| Model | `main/services/redis-guard.ts` | 命令白名单与参数校验 |
| Controller | `main/services/redis.service.ts` | 取连接、解密、db/pattern 校验、调用连接器 |
| Controller | `main/controllers/redis.controller.ts` | `redis:*` IPC 注册 |
| View | `renderer/src/components/workspace/RedisWorkspace.tsx` | 库切换、键列表、详情、控制台 |
| View | `renderer/src/stores/workspace.store.ts` | Tab 类型扩展（sql / redis） |

## 依赖

- 新增 `ioredis`（Redis 官方推荐的 Node 客户端，支持 SCAN 游标、pipeline、ACL 用户名与 db 选项）。不引入图形化 Redis 库。

## 关键决策

1. **每次请求短连接**：与 MySQL 连接器保持一致，避免主进程持有长连接与重连状态；远程延迟问题记录在风险中。
2. **键列表类型与 TTL 用 pipeline 批量取**：一页 200 个键产生 400 条命令，一次往返完成，避免逐键 RTT。
3. **SCAN 游标透传**：游标由界面持有，主进程无状态；加载更多只是带同一 pattern 再请求一次，界面按键名去重。
4. **控制台白名单**：只允许固定只读命令，`KEYS`、写命令、管理命令显式拒绝；解析只按空白切分，不支持引号，含 `;|` 反引号 `$(` 的整行直接拒绝。
5. **库数量**：`CONFIG GET databases` 读取，失败回退 16；库索引再校验 0–99。
6. **截断策略**：详情最多 200 个元素，单值 500 字符；命令输出 500 行。截断在连接器完成，界面只展示标记。
7. **Tab 类型扩展**：`WorkspaceTab` 改为 `SqlTab | RedisTab` 判别联合，`openRedisTab` 与 `openSqlTab` 共用去重逻辑。

## 风险

- 大 string 使用 `GET` 会完整取回，超大 value 仍占用内存；P2 依赖 500 字符展示截断控制界面压力，后续可改 `GETRANGE`。
- 库索引超出 `databases` 配置时 Redis 报错，需映射为可读提示。
