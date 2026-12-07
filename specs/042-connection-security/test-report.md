# 042 阶段测试报告

> 执行日期：2026-12-05　　方式：自动验证 + 2026-12-07 D2 真实握手与界面验收
> 结论：**自动验证与真实环境验收通过；验收中发现并修复 MySQL verify-full 未校主机名**

## 环境

| 项 | 值 |
|---|---|
| 应用版本 | ops-agent-desktop 0.1.0 |
| 用例总数 | 467 通过 / 25 跳过（跳过为需 Docker 的集成测试） |
| 新增用例 | 15（安全工具 11 + 导入导出 4） |

## 结果

| 编号 | 检查 | 结果 |
|---|---|---|
| A1 | `npm run typecheck` | 通过 |
| A2 | `npm run build` | 通过 |
| A3 | `npm test` | 467 passed / 25 skipped |
| A4 | 既有连接导入导出用例（10 例） | 通过，导出格式对旧连接保持字节一致 |

### spec 验收项（可在本机验证的部分）

| 编号 | 项 | 结果 |
|---|---|---|
| P3 | 指纹格式与算法解析 | 通过（`connection-security.test.ts`：`SHA256:` 前缀、43 位 base64、算法名解析、大小写与空白容错） |
| P4 | `require` 只加密不校验 | 通过（结构断言 `{rejectUnauthorized:false}`） |
| P5 | `verify-ca` 校链跳过主机名 | 通过（`checkServerIdentity` 返回 undefined） |
| P6 | `disable` 保持原行为 | 通过（返回 undefined，不传 ssl） |
| P7 | 导入导出保留三字段 | 通过（含默认值不写入导出文件） |
| R4 | `verify-*` 缺 CA 保存/测试拒绝 | 通过（service 与 UI 双层校验） |
| R5 | 非 PEM 证书拒绝 | 通过（逐段 `X509Certificate` 解析，支持多证书拼接） |
| R6 | probe 参数越权 | 通过（只接受 host/port，非法端口直接返回可读错误） |

### 未能在本机验证（挂起）

| 编号 | 项 | 原因 |
|---|---|---|
| P1/P2 | 首连固定指纹、二次匹配 | 需真实 SSH 主机（D2） |
| R1/R2 | 指纹不一致拒绝、不覆盖 | 需构造主机密钥变更；逻辑已由 `sameFingerprint` + `rememberHostKey`（已有指纹直接返回 false）覆盖单元测试 |
| R3 | `verify-full` 主机名不匹配 | 需自签证书服务端 |
| R7 | 服务器不支持 TLS | 需真实 MySQL/PG 实例 |
| 界面 | 指纹按钮、TLS 下拉、CA 文本框 | 需人工走查（Electron 未启动） |

## 行为变更

1. SSH 连接现在**默认校验主机指纹**：配置里没有指纹时，首次连接成功后自动写入并追加审计 `ui_ssh_trust_host_key`；已有指纹时**永不覆盖**，不匹配直接拒绝。
2. MySQL / PostgreSQL 支持 TLS 模式与 CA；默认 `disable`，旧连接行为不变。
3. `connections.json` 新增三个可选字段，版本仍为 1，无需迁移。
4. 导出文件仅在非默认值或存在 CA/指纹时写入新字段，旧导出格式不受影响。

## 遗留风险（写入 spec 与文档）

- **首次 TOFU 被劫持**：若第一次连接时已遭中间人，指纹会被固化成攻击者的。缓解：连接表单提供「读取指纹」供人工核对；审计可追溯；生产连接建议先核对再保存。
- **`require` 不防中间人**：文案已写明，仍需在文档与培训中强调。
- CA 存放在 `connections.json`（公共材料），导出文件中会包含。

## 真实环境验收（2026-12-07，D2）

服务层（临时 vitest，真实握手）：

| 项 | 场景 | 结果 |
|---|---|---|
| P1 | D2 SSH 首连（空指纹） | 通过：自动记录 `SHA256:UPR/LzRJtD/…` |
| P2 | 二次连接（已保存指纹） | 通过：匹配成功，无变更提示 |
| R1 | 错误指纹连接 | 拒绝：“主机指纹与已保存的不一致…”，且未触发 onTrustHostKey |
| P4 | MySQL `require` | 通过 |
| P5 | MySQL `verify-ca` + 正确 CA | 通过 |
| — | MySQL `verify-ca` + 错误 CA | 拒绝：`self signed certificate in certificate chain` |
| R7 | PG（服务端 SSL=off）+ `require` | 拒绝：SSL 协商错误 |

界面（真实连接副本 + CDP 驱动）：

| 项 | 结果 |
|---|---|
| SSH 指纹字段与「读取指纹」 | 通过：显示已保存指纹；按钮存在 |
| R1/R2 指纹变更 | 通过：改为错误指纹后“测试连接”返回不一致错误；`connections.json` 中指纹未被覆盖 |
| TLS 下拉 | 通过：关闭 / 仅加密 / 校验 CA / 校验 CA 与主机名四项 |
| CA 文本框 | 通过：切到 verify-ca 后出现；verify-* 缺 CA 就地报错“校验证书需要提供 CA 证书” |
| R3 verify-full 主机名 | 修复后通过：证书无 IP SAN 时连接被拒；`verify-ca` 仍可连接 |
| R5 非 PEM | 通过（自动与界面校验） |

### 验收中发现并修复：MySQL verify-full 实际未校主机名

- 现象：`verify-full` 使用 D2 自签证书（CN=MySQL_Server…，无 SAN）仍能连接。
- 根因：mysql2 3.24.6 只有 `ssl.verifyIdentity === true` 才启用主机名校验，否则注入 no-op；仅设 `rejectUnauthorized` 会退化为 `verify-ca`。另外 mysql2 对 IP 主机不设 servername，直接跳过主机名校验。
- 修复：`tls-options.ts` 在 verify-full 返回 `verifyIdentity: true`；`mysql.connector.ts` 的 `createClient` 在 IP 连接时用 Node `tls.checkServerIdentity` 补校验，失败即关闭连接。
- 回归：verify-ca 正确 CA 通过、verify-full 无 IP SAN 拒绝、require 通过；typecheck 通过。pg 忽略 `verifyIdentity`，行为不变。
- 残留限制：MySQL verify-full 的 IP 补校验要求证书包含对应 IP SAN；D2 自动生成证书没有 SAN，因此按预期被拒绝。

## 结论

自动验证与 D2 真实环境验收通过。验收中发现并修复了 MySQL verify-full 退化为 verify-ca 的安全缺陷，回归通过；无剩余 P0/P1 缺陷。
