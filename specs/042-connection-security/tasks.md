# 042 任务拆分

> 每个任务 ≤ 1 天；完成标准必须可判定。

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 定义接口契约 | `shared/api.ts` 增 `TlsMode`、`tlsMode`/`tlsCa`/`hostKeyFingerprint`（Input、Summary、Portable）与 `SshProbeResult`；typecheck 通过 | 完成 |
| T2 | 指纹工具与测试 | 新增 `connectors/ssh-hostkey.ts`：`fingerprintHostKey(key)` 返回 `SHA256:<base64>`、`sameFingerprint(a,b)` 容错比较；单测覆盖固定向量、大小写、空白 | 完成 |
| T3 | TLS 选项构造与测试 | 新增 `connectors/tls-options.ts`：`buildSslOptions(mode, ca)` 四模式映射；`disable` 返回 undefined；单测断言结构 | 完成 |
| T4 | SSH 指纹校验与探测 | `buildConfig` 加 `hostVerifier`；不匹配返回可读错误；新增 `probeHostKey(host, port)` 只取公钥并 5 秒超时；单测覆盖匹配/不匹配/首次 | 完成 |
| T5 | 首连指纹落盘与审计 | `ssh.service` 在连接成功后写 `hostKeyFingerprint` 并追加审计 `ui_ssh_trust_host_key`（含主机、算法、指纹前缀）；单测或手工可验 | 完成 |
| T6 | 连接校验与保存 | `connection.service.validate` 校验 TLS 模式、CA 必填与可解析、指纹格式、CA 长度；保存写入新字段；`testConnection` 透传 | 完成 |
| T7 | 导入导出 | `connection-io` 导出含三字段（不含密钥），导入旧格式按默认；`connection-io.test.ts` 覆盖 | 完成 |
| T8 | IPC 与 preload | `ssh:probeHostKey` 通道、controller 注册、preload 暴露；无参数越权（只收 host/port） | 完成 |
| T9 | 连接弹窗 | SSH 显示指纹 + 「读取指纹」按钮 + 失败提示；MySQL/PG 显示 TLS 模式与 CA；verify-* 空 CA 就地报错 | 完成 |
| T10 | 回归与报告 | typecheck / build / test 全绿；逐条勾 spec 验收；写 `test-report.md`，说明真实证书链路用例待环境 | 进行中 |

## 依赖顺序

T1 → T2/T3（并行）→ T4（依赖 T2）→ T5 → T6（依赖 T3）→ T7 → T8 → T9 → T10。

T6 与 T8 可并行：一个在后端校验，一个只加通道。

## 注意

- `hostKeyFingerprint` 的格式校验放在 service，不放在 connector：connector 每次连接都会算指纹，不能因存了个坏格式就崩。
- 首连落盘只写一次：已存在指纹时**永不覆盖**（否则等于取消锁定）。
