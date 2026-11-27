# 002 连接管理

## 背景与目标

P1 第一阶段。把连接树从 Mock 数据换成真实数据，支持 MySQL 连接的增删改查、密码加密存储与连通性测试，为 003 SQL 工作区提供连接来源。

## 范围

**做**

- 连接树读取本地存储并分组展示（生产 / 测试 / 本地）
- 新建、编辑、删除连接
- 密码使用 Electron `safeStorage` 加密，界面不回显
- MySQL「测试连接」，返回耗时与可读错误
- 连接元数据持久化，重启后保留

**不做**

- 执行 SQL、查询历史（003）
- Redis / SSH 的真实连接（P2）
- 连接分组自定义、导入导出（P4）
- 多窗口同步

## 用户故事

- 作为用户，我能新建一个 MySQL 连接并测试，成功后它出现在连接树里。
- 作为用户，我重启应用后连接仍在，不需要重新填写。
- 作为用户，我编辑连接时不重新输入密码也能继续使用原密码。
- 作为用户，密码错误或主机不可达时，我能看到明确的中文提示。

## 界面与交互

- 连接树顶部「+」打开新建弹窗；行内 hover 出现编辑、删除按钮。
- 弹窗字段：名称、类型（仅 MySQL 可选）、主机、端口、用户名、密码、数据库、环境、只读开关。
- 弹窗底部：测试连接（显示结果与耗时）、取消、保存。
- 编辑时密码留空表示保持不变。
- 删除前二次确认。

## 接口契约

| 通道 | 参数 | 返回 |
|---|---|---|
| `connections:list` | 无 | `ConnectionSummary[]` |
| `connections:save` | `ConnectionInput` | `ConnectionSummary` |
| `connections:remove` | `id: string` | `void` |
| `connections:test` | `ConnectionInput` | `{ ok, message, latencyMs? }` |

```ts
interface ConnectionSummary {
  id: string
  name: string
  type: 'mysql' | 'redis' | 'ssh'
  host: string
  port: number
  username: string
  database: string
  env: 'prod' | 'test' | 'local'
  readonly: boolean
  hasSecret: boolean
  createdAt: string
  updatedAt: string
}

interface ConnectionInput {
  id?: string
  name: string
  type: 'mysql' | 'redis' | 'ssh'
  host: string
  port: number
  username: string
  password?: string
  database: string
  env: 'prod' | 'test' | 'local'
  readonly: boolean
}
```

## 数据模型

`userData/connections.json`：

```json
{ "version": 1, "connections": [{ "id": "...", "name": "...", "...": "..." }] }
```

`userData/secrets.json`：`{ "<id>": "<safeStorage 加密后的 base64>" }`

**存储取舍**：P1 使用加密 JSON 文件而非 SQLite，避免引入 better-sqlite3 原生模块与 Electron 重编译。连接数量级很小，JSON 足够；查询历史与审计数据量上来后再迁移 SQLite，Repository 接口不变。

## 权限与安全

- 密码只进不出：`ConnectionSummary` 只暴露 `hasSecret`，不返回密文或明文。
- safeStorage 不可用时拒绝保存密码，不降级为明文。
- 文件原子写入（临时文件 + rename），避免写坏配置。
- 删除连接同时删除对应密钥。
- 测试连接使用 5s 超时，不返回原始堆栈。

## 验收标准

- [ ] 新建连接后立即出现在对应环境分组
- [ ] 重启应用连接仍在，密码可用
- [ ] 编辑时密码留空不覆盖原密码
- [ ] 删除后连接与密钥都消失
- [ ] 错误密码、端口拒绝、主机不可达均有中文提示
- [ ] `connections.json` 与 `secrets.json` 中无明文密码
- [ ] `npm run typecheck`、`npm run build` 通过

## 风险与待定

- P1 仅实现 MySQL 测试；Redis / SSH 类型先允许保存，测试提示「暂未支持」。
- Windows 以外平台的 safeStorage 依赖系统密钥环，需在 macOS 复验。
