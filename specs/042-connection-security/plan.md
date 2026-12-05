# 042 技术方案

> 关联：[spec.md](./spec.md)

## 1. 方案要点

### 1.1 SSH 主机指纹

- 计算对象：`ssh2` 的 `hostVerifier(key: Buffer)` 提供的**原始主机公钥字节**，做 `sha256` 后 base64，格式 `SHA256:<base64>`（与 `ssh-keygen -lf` 的 SHA256 列一致，方便用户人工核对）。
- `buildConfig` 增加：
  ```ts
  config.hostVerifier = (key, callback) => {
    const fingerprint = fingerprintHostKey(key)
    if (!target.hostKeyFingerprint) {
      // 首次：记录到 pendingHostKey，交由调用方落盘；并放行本次连接
      pending = fingerprint
      callback?.(true)
      return true
    }
    const matched = sameFingerprint(target.hostKeyFingerprint, fingerprint)
    callback?.(matched)
    if (!matched) lastHostKeyError = '...'
    return matched
  }
  ```
- ssh2 的 `hostVerifier` 回调不能异步，因此**首次信任的落盘在连接器之外完成**：`SshConnectorResult` 增加 `trustedHostKey?: string`，由 `ssh.service.connect` 在 `ready` 之后调用 `rememberHostKey(connectionId, fingerprint, algorithm)` 写仓储并追加审计。
- 指纹不一致时 ssh2 会以 `Host key verification failed` 结束，连接器把 `lastHostKeyError` 转成可读错误，避免把驱动异常直出。

### 1.2 TLS 选项映射

| 模式 | mysql2 | pg |
|---|---|---|
| `disable` | 不传 `ssl` | 不传 `ssl` |
| `require` | `{ rejectUnauthorized: false }` | `{ rejectUnauthorized: false }` |
| `verify-ca` | `{ ca, rejectUnauthorized: true }`（`checkServerIdentity` 返回 undefined 以跳过主机名） | `{ ca, rejectUnauthorized: true, checkServerIdentity: () => undefined }` |
| `verify-full` | `{ ca, rejectUnauthorized: true }`（默认校验主机名） | `{ ca, rejectUnauthorized: true }` |

`verify-ca` 跳过主机名校验是它与 `verify-full` 的唯一区别；两者都必须校验证书链，否则就是 `require`。

### 1.3 数据流

```
ConnectionInput.tlsMode/tlsCa/hostKeyFingerprint
  → connection.service.validate()  校验证书可解析、verify-* 必填 CA
  → StoredConnection（connections.json）
  → resolveXxxTarget() 带上 tls / hostKeyFingerprint
  → connector 建连时应用
```

## 2. 目录影响

| 层 | 文件 | 改动 |
|---|---|---|
| 契约 | `shared/api.ts` | `TlsMode`、三个可选字段、`SshProbeResult` |
| Model | `models/connection.repository.ts` | `StoredConnection` 增字段；`rememberHostKey()` |
| Model | `connectors/ssh.connector.ts` | `hostVerifier`、指纹计算、`trustedHostKey` 返回、`probeHostKey()` |
| Model | `connectors/mysql.connector.ts` / `postgres.connector.ts` | `buildSslOptions()` 应用 |
| Service | `services/connection.service.ts` | 校验、保存、测试连接透传、导入导出字段 |
| Service | `services/connection-io.ts` | 导出/导入三个字段 |
| Service | `services/ssh.service.ts` | 首连指纹落盘 + 审计 |
| Controller | `controllers/connection.controller.ts`（新增 `ssh:probeHostKey` 归 ssh.controller） | 新 IPC |
| preload | `preload/index.ts` | 暴露 `probeHostKey` |
| View | `components/sidebar/ConnectionDialog.tsx` | 指纹区与 TLS 区 |
| 测试 | `connectors/*.test.ts`、`services/connection-io.test.ts` | 新增映射与兼容用例 |

## 3. 校验规则

保存时（`validate`）：

1. `tlsMode` 只对 mysql/postgres 生效，其他类型存 `disable`。
2. `tlsMode` 为 `verify-ca` / `verify-full` 时，`tlsCa` 必须非空，且能被 `new crypto.X509Certificate(pem)` 解析；否则报"CA 证书无法解析"。
3. 非 verify 模式忽略 `tlsCa`（但保留在存储里，便于切回时不丢）。
4. `hostKeyFingerprint` 只对 ssh 生效；格式必须匹配 `^SHA256:[A-Za-z0-9+/=]{43,44}$`，否则拒绝保存。
5. 证书内容超过 32KB 直接拒绝（防止把整个文件塞进来）。

## 4. 兼容与迁移

- `connections.json` 版本保持 1，字段全部可选；读取时缺失按默认（`tlsMode: 'disable'`、其余空）。
- 旧连接不弹任何提示；首次 SSH 连接自动固定指纹（TOFU）并写审计。
- 导入旧格式（无字段）→ 使用默认值，不报错。

## 5. 测试策略

纯函数优先，避免依赖真实服务：

- `fingerprintHostKey`：固定 key 字节 → 期望指纹；大小写/空白容错。
- `buildSslOptions(mode, ca)`：四种模式的返回结构与字段断言；`disable` 返回 `undefined`。
- `validate` 层：CA 空/非法/超长、指纹格式错误，均拒绝。
- `connection-io`：导出含新字段，导入旧格式不报错。
- 集成（需环境，标记 skip）：`verify-full` 对自签证书失败、对正确 CA 成功。

## 6. 风险

| 风险 | 处理 |
|---|---|
| ssh2 `hostVerifier` 版本签名差异（`callback` 可选） | 实现同时支持返回值与 callback 两种形式，加注释说明 |
| mysql2 的 `checkServerIdentity` 行为与 pg 不同 | `verify-ca` 在两个驱动分别写测试（结构断言），真实链验证留集成用例 |
| 首次 TOFU 被劫持 | 文案提示先核对指纹；审计可追溯；不做静默忽略 |
