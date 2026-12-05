# 042 连接安全加固

> 状态：待评审　　spec 编号：042　　对应待办：ENG-02
> 关联：[分阶段开发计划](../../docs/待开发功能分阶段开发计划.md)（阶段 0）、[041](../041-sql-guard-parser/spec.md)

## 背景与目标

当前三条连接通道都没有身份校验：

| 通道 | 现状（代码位置） | 问题 |
|---|---|---|
| SSH | `connectors/ssh.connector.ts` 的 `buildConfig` 只设 host/port/username，未设 `hostVerifier` | ssh2 默认接受任何主机公钥，中间人可以完全接管会话（含 SFTP 上传、脚本执行） |
| MySQL | `connectors/mysql.connector.ts` 的 `createConnection` 无 `ssl` | 明文传输，凭据与结果在链路上裸奔 |
| PostgreSQL | `connectors/postgres.connector.ts` 的 `Client` 无 `ssl` | 同上；PG 在非 localhost 时通常要求 TLS，现状下要么连不上，要么被迫降级 |

对运维工具而言这不是"编造的安全焦虑"：SSH 通道即将承载脚本执行（044），一个被劫持的会话可以直接在目标机执行命令；数据库连接承载凭据与业务数据。

目标：SSH 增加主机公钥指纹校验（不匹配直接拒绝），MySQL / PostgreSQL 增加可配置的 TLS 模式与 CA 校验。**默认行为尽量保持现状**（TLS 默认关闭），但一旦用户选择加密，就必须真的校验证书，不允许"选了 verify 却只加密不验证"。

## 范围

**做**

- SSH 主机公钥指纹：SHA-256 指纹存储与比对；首次连接采用 TOFU（信任并固定），之后指纹变化一律拒绝并提示。
- 连接表单提供"读取主机指纹"入口（无需登录，只取 host key），把指纹写入连接配置。
- MySQL / PostgreSQL TLS 模式：`disable`（默认）/ `require`（加密不校验）/ `verify-ca`（校验 CA）/ `verify-full`（校验 CA + 主机名）。
- CA 证书 PEM 文本存储与表单填写；模式为 verify-* 时必填且校验证书可解析。
- 连接导入导出包含 `tlsMode` / `tlsCa` / `hostKeyFingerprint`（公共材料，非密钥）。
- 旧连接文件无需迁移：新增字段全部可选，缺失按默认处理。

**不做**

- 不做客户端证书（mTLS）、SSH 证书认证、known_hosts 文件导入。
- 不做证书过期提醒、证书轮换流程、TLS 版本与加密套件配置。
- 不改 Redis / MongoDB / SQLite 的连接安全（Redis TLS 与 Mongo 连接串参数另行评估）。
- 不做"指纹变化时自动更新"——变化只能由用户显式确认，符合 fail closed。

## 用户故事

1. 作为运维，我第一次连某台生产机时，工具告诉我并记住了它的主机指纹；第二次连接时如果指纹变了，连接直接失败并说明原因，而不是静默连上。
2. 作为 DBA，我在连生产库时选择 `verify-full` 并粘贴 CA，连接失败时能看出是证书问题，而不是拿到一个含糊的驱动异常。
3. 作为迁移者，我把连接配置导出到另一台机器，TLS 设置与 CA 跟着走，不需要重新翻证书。

## 界面与交互

连接弹窗（`ConnectionDialog`）按类型显示：

| 类型 | 新增控件 |
|---|---|
| SSH | 「主机指纹」只读展示 + 「读取指纹」按钮 + 策略说明（首次信任并固定 / 变化即拒绝） |
| MySQL / PostgreSQL | 「TLS 模式」下拉（关闭 / 仅加密 / 校验 CA / 校验 CA 与主机名）+ 「CA 证书」多行文本框（verify-* 时显示且必填） |

交互要求：

- 「读取指纹」失败（端口不通、超时、非 SSH 服务）时给出明确提示，不清空已有指纹。
- 切换 TLS 模式为 `disable` 或 `require` 时隐藏 CA 输入，但不清空已填内容（切回时仍在）。
- 保存时校验：`verify-*` 且 CA 为空 → 就地报错并定位到该字段。
- 指纹与证书都不属于密钥，允许随连接导出；界面上给出说明"CA 证书与主机指纹会包含在导出文件中"。

## 接口契约

`shared/api.ts`：

```ts
export type TlsMode = 'disable' | 'require' | 'verify-ca' | 'verify-full'

// ConnectionInput / ConnectionSummary / ConnectionPortable 各增：
tlsMode?: TlsMode
/** PEM 文本；仅 verify-* 使用 */
tlsCa?: string
/** SSH 主机公钥 SHA-256 指纹，格式 "SHA256:<base64>" */
hostKeyFingerprint?: string
```

新增 IPC：

```ts
// 只读取主机公钥，不做认证；用于表单"读取指纹"
'ssh:probeHostKey': (input: { host: string; port: number }) => Promise<{
  ok: boolean
  fingerprint?: string
  algorithm?: string
  message?: string
}>
```

既有通道不变。`connections:test` 在 SSH 场景下若指纹不匹配，返回 `{ ok:false, message:'主机指纹与已保存的不一致…' }`。

## 数据模型

`StoredConnection` 增加三个可选字段（`connections.json` 版本仍为 1，读取时缺失即默认）：

| 字段 | 默认 | 说明 |
|---|---|---|
| `tlsMode` | `disable` | MySQL / PostgreSQL 有效；其他类型忽略 |
| `tlsCa` | 空 | PEM 文本，仅 verify-* 使用 |
| `hostKeyFingerprint` | 空 | SSH 有效；空表示尚未固定（首次连接后写入） |

凭据仍存钥匙串，CA 与指纹是公共材料，落在 `connections.json`。

## 权限与安全

- **Fail closed**：SSH 指纹不匹配 → 拒绝连接，不提供"忽略一次"选项；`verify-*` 未提供 CA → 拒绝保存。
- 首次连接的 TOFU 必须在审计中留痕（`ui_ssh_trust_host_key`，含主机、算法、指纹前缀），用户可查。
- 不允许 `require` 模式伪装成校验：`require` 明确标注"仅加密，无法防中间人"。
- `probeHostKey` 只接受 host/port，不接收用户名与密码，避免被当成探测工具滥用；单次超时 5 秒。
- 指纹比对忽略大小写与空白差异，但算法必须一致；比对对象是 ssh2 提供的原始 key 字节的 SHA-256。

## 验收标准

**正向**

| 编号 | 场景 | 预期 |
|---|---|---|
| P1 | 新 SSH 连接首次连上 | 指纹写入配置，审计有信任记录 |
| P2 | 同一主机再次连接 | 指纹匹配，正常连接 |
| P3 | 「读取指纹」按钮 | 返回 `SHA256:` 前缀指纹，算法为 `ssh-ed25519`/`ssh-rsa` 之一 |
| P4 | MySQL `require` | 连接使用 TLS（`ssl` 生效），不校验证书 |
| P5 | MySQL/PG `verify-ca` + 正确 CA | 连接成功 |
| P6 | TLS `disable`（默认，旧连接） | 与改造前行为一致 |
| P7 | 导出再导入 | `tlsMode` / `tlsCa` / `hostKeyFingerprint` 保留 |

**拒绝**

| 编号 | 场景 | 预期 |
|---|---|---|
| R1 | 指纹与保存值不一致 | 连接失败，提示"主机指纹与已保存的不一致，可能被中间人劫持" |
| R2 | 已保存指纹但目标换成别的机器 | 同上，不得自动覆盖 |
| R3 | `verify-full` 且主机名与证书不匹配 | 连接失败 |
| R4 | `verify-ca` 但 CA 为空 | 保存时即拒绝；测试连接亦拒绝 |
| R5 | CA 文本不是有效 PEM | 保存时拒绝，提示无法解析 |
| R6 | 非 SSH 服务端口执行 probe | 超时或握手失败后返回可读错误，不泄露内部异常 |
| R7 | TLS 模式为 `verify-*` 但服务器不支持 TLS | 连接失败并说明是 TLS 协商问题 |

**回归**

- 既有 `ssh.connector.test.ts`、`postgres.connector.test.ts`、`mysql.connector.integration.test.ts` 不退化。
- 连接导入导出用例（`connection-io.test.ts`）通过，新增字段出现在导出结果中。
- `npm run typecheck` / `build` / `test` 全绿。

## 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 已有连接的指纹为空，首连即自动固定 | 若第一次连接时已被劫持，指纹会被固化成攻击者的 | 建议在连接表单加"读取指纹并人工核对"引导；生产连接提示先核对；审计留痕可追溯 |
| 用户把 `require` 理解为"安全" | 加密不校验，仍可被中间人 | 文案明确写出"不校验证书，无法防中间人" |
| CA 存入 connections.json | 与凭据同文件 | CA 是公共材料，可接受；导出文件已声明包含 CA |
| ssh2 `hostVerifier` 是同步回调，无法在回调里写仓储 | 首连指纹需由 service 落盘 | 连接器返回"新指纹"，service 在连接成功后写入并审计 |

**待定**

1. 是否需要在连接列表上标识"未固定指纹 / 已固定 / TLS 已启用"？建议后续在连接树 tooltip 显示，本 spec 不做。
2. `require` 是否也要校验主机名？不校验——这正是它与 verify-full 的区别，文案必须写清。
