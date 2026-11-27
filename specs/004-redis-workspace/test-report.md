# P2 Redis 阶段测试报告

> 关联：[004 Redis 工作区](./spec.md)
> 状态：自动与集成测试通过，UI 手工用例待验收

## 环境

- 系统：Windows
- Redis：8.10.2（本机服务 `127.0.0.1:6379`，无密码）
- 演示数据：
  - db0：1204 个键，含 5000 字段 Hash、5000 元素 List
  - db1：31 个键
  - 种子脚本：[seed-redis.lua](../../tests/fixtures/seed-redis.lua)

## 自动检查结果

| 检查项 | 命令 | 结果 |
|---|---|---|
| 只读命令校验单测 | `npm test` | 7 通过 |
| Redis 连接器集成测试 | `OPS_TEST_REDIS=1 npm test` | 6 通过 |
| 类型检查 | `npm run typecheck` | 通过 |
| 构建 | `npm run build` | 通过 |
| 启动冒烟 | `npm run start` | 窗口启动，无 renderer JS 报错 |

## 用例覆盖

| 编号 | 用例 | 结果 | 说明 |
|---|---|---|---|
| P2-01 | 多库切换与 SCAN | 部分通过 | 集成测试验证 SCAN 游标、MATCH、类型与 TTL；多库切换待 UI 手工确认 |
| P2-02 | Hash / List / ZSet 与 TTL | 通过 | 集成测试校验字段、元素、分数与 TTL |
| P2-03 | 大 key 截断 | 通过 | 600 字符 string 返回 500 字符并标记截断；大 Hash / List 已预置 |
| P2-04 | SET / DEL / FLUSHALL 拒绝 | 通过 | 白名单与禁用表拦截；控制台不提供任意命令通道 |

## 待执行（UI 手工）

1. 点击 Redis 连接打开工作区，切换 db0 / db1，确认键数量分别为 1204 / 31。
2. 输入 `shop:big:hash` 或 `shop:user:1` 的 pattern，确认过滤与「加载更多」。
3. 打开 5000 字段 Hash 与 5000 元素 List，确认只显示前 200 个并提示截断。
4. 控制台执行 `GET shop:user:1`、`SCAN 0 MATCH shop:user:* COUNT 10`，再执行 `SET a 1`、`FLUSHALL`，确认被拒绝。
5. 编辑连接换一个库并重启应用，确认默认库与凭据仍可用。

## 缺陷

无。

## 结论

代码层与真实 Redis 的自动、集成测试全部通过。UI 手工用例完成后，004 闭环。
