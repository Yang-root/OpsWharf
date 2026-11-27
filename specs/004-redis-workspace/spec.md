# 004 Redis 工作区

## 背景与目标

P2 第一项。基于 002 的连接管理，提供 Redis 只读浏览能力：选择库、按 pattern 扫描键、查看键内容与 TTL，并提供一个只读命令控制台，满足日常排查需要。

## 范围

**做**

- 点击 Redis 连接打开独立工作区 Tab，同一连接复用同一 Tab
- 库切换：范围来自 `CONFIG GET databases`，无权限时按 16 个库展示
- pattern 过滤 + `SCAN` 游标分页，每页 200 个键，界面最多保留 500 个键
- 键列表展示键名、类型、TTL（`-1` 永久、`-2` 已失效）
- 键详情预览：string / hash / list / set / zset，展示长度、TTL 与截断提示
- 只读命令控制台：白名单校验、单条命令、结果按行展示
- 连接表单与「测试连接」支持 Redis 类型

**不做**

- 任何写命令（SET / DEL / EXPIRE / RENAME / FLUSH*）
- 发布订阅、MONITOR、事务、Lua、DEBUG、CONFIG 类命令
- Stream 内容预览（只显示类型与长度，界面给出说明）
- 键名搜索以外的管理功能（删除、重命名、TTL 修改）
- 工作区状态持久化（切 Tab 后重新扫描）

## 用户故事

1. 作为运维，我想浏览 Redis 某个库的键，按前缀过滤，快速确认缓存是否写入。
2. 作为运维，我想查看一个 Hash / List / ZSet 的开头部分和 TTL，判断数据是否异常。
3. 作为运维，我想临时执行 `GET`、`HGETALL` 这类只读命令，但不希望误执行写命令。

## 界面与交互

- 工作区顶部工具条：Redis 图标、连接名、`只读` 徽标、库下拉框、pattern 输入框、「扫描」按钮、「命令」开关。
- 左侧键列表（宽 280px）：每行键名 + 类型徽标 + TTL；底部显示已加载数量与「加载更多」。
- 右侧详情：键名、类型、TTL、长度；内容表格（名称 / 值）；超限提示；未选中时显示占位说明。
- 命令控制台：右侧底部面板，输入命令后 `Enter` 或点击「执行」，输出按行展示，错误以红色文案显示。
- 切换库时清空键列表、详情与控制台输出，并立即按当前 pattern 扫描一次。
- 已知错误（密码错误、连不上、DB 不存在、键过期）以可读中文提示，不展示堆栈。

## 接口契约

| 通道 | 参数 | 返回 |
|---|---|---|
| `redis:overview` | `{ connectionId }` | `RedisOverview` |
| `redis:scan` | `RedisScanInput` | `RedisScanResult` |
| `redis:inspect` | `RedisDetailInput` | `RedisKeyDetail` |
| `redis:command` | `RedisCommandInput` | `RedisCommandResult` |

```ts
export interface RedisOverview {
  version: string
  totalDatabases: number
  databases: { index: number; keys: number }[]
}

export interface RedisScanInput {
  connectionId: string
  db: number
  cursor: string
  pattern?: string
  count?: number
}

export interface RedisKeyInfo {
  key: string
  type: string
  ttl: number
}

export interface RedisScanResult {
  cursor: string
  done: boolean
  keys: RedisKeyInfo[]
}

export interface RedisDetailInput {
  connectionId: string
  db: number
  key: string
}

export interface RedisEntry {
  name: string
  value: string
}

export interface RedisKeyDetail {
  key: string
  type: string
  ttl: number
  total: number | null
  entries: RedisEntry[]
  truncated: boolean
}

export interface RedisCommandInput {
  connectionId: string
  db: number
  command: string
}

export interface RedisCommandResult {
  rows: string[]
  durationMs: number
}
```

## 只读规则

1. 应用不提供任意命令通道，所有浏览操作只调用固定只读命令。
2. 控制台命令先经白名单与参数校验，再交给驱动执行：

| 类别 | 允许命令 | 参数约束 |
|---|---|---|
| string | GET、MGET、STRLEN | MGET ≤ 100 个键 |
| 通用 | TYPE、TTL、PTTL、EXISTS、SCAN、DBSIZE、INFO | EXISTS ≤ 100；SCAN COUNT ≤ 500；INFO 仅 0 参数 |
| hash | HGET、HMGET、HGETALL、HKEYS、HVALS、HLEN、HSCAN | HMGET ≤ 100；HSCAN COUNT ≤ 500 |
| list | LLEN、LRANGE、LINDEX | LRANGE 区间跨度 ≤ 200 |
| set | SCARD、SMEMBERS、SSCAN、SISMEMBER | SSCAN COUNT ≤ 500 |
| zset | ZCARD、ZRANGE、ZSCORE、ZSCAN | ZRANGE 跨度 ≤ 200；ZSCAN COUNT ≤ 500 |

3. 显式拒绝：写命令（SET / DEL / FLUSHALL / FLUSHDB / EXPIRE / RENAME 等）、`KEYS`（阻塞风险）、`CONFIG`、`EVAL` / `SCRIPT`、`SUBSCRIBE` / `PSUBSCRIBE` / `MONITOR`、`DEBUG`、`SHUTDOWN`、`CLUSTER`、`MIGRATE`。
4. 命令文本中出现 `;`、`|`、`` ` ``、`$(` 直接拒绝；单条命令长度 ≤ 512 字符，参数数 ≤ 100。
5. 键详情最多返回 200 个元素，单值显示截断至 500 字符；命令输出最多 500 行。
6. 扫描只用 `SCAN`，不使用 `KEYS`。

## 数据模型

不新增持久化数据。连接复用 `connections.json`，密码复用 `secrets.json`（safeStorage 密文）；工作区状态只存在于渲染进程内存。

## 权限与安全

- 密码只在主进程解密，IPC 入参不含凭据。
- 即使连接关闭「只读模式」，P2 仍强制只读。
- `INFO` 只解析版本与 keyspace，不向前端透出完整内容；`CONFIG` 仅主进程内部用于读取库数量。
- 错误信息做中文映射，不透出原始堆栈与连接串。

## 验收标准

- [ ] 点击 Redis 连接打开工作区，重复点击复用 Tab
- [ ] 切换库后键列表刷新，键数量与 `DBSIZE` / `INFO keyspace` 一致
- [ ] pattern 过滤生效，SCAN 分页可加载更多，重复键去重
- [ ] string / hash / list / set / zset 详情内容与 TTL 正确
- [ ] 大 key 预览截断并提示，界面不卡死
- [ ] 控制台 `GET` 成功；`SET`、`DEL`、`FLUSHALL`、`KEYS` 被拒绝
- [ ] `;`、`|`、`$()` 等字符被参数校验拒绝
- [ ] `npm run typecheck`、`npm run build` 通过

## 风险与待定

- 每次请求新建连接，远程高延迟下比长连接慢；P2 先保证简单与隔离，后续按需改连接池。
- `CONFIG GET databases` 常被 ACL 禁用，库数量回退为 16，可能出现空库选项。
