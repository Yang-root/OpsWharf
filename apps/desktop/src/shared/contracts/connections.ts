export interface AppInfo {
  name: string
  version: string
  platform: string
}

export type ConnectionType = 'mysql' | 'postgres' | 'redis' | 'ssh' | 'sqlite' | 'mongodb'
export type Environment = 'prod' | 'test' | 'local'

/**
 * 数据库 TLS 模式：
 * - disable：不加密
 * - require：加密但不校验证书（无法防中间人）
 * - verify-ca：校验证书链，跳过主机名
 * - verify-full：校验证书链与主机名
 */
export type TlsMode = 'disable' | 'require' | 'verify-ca' | 'verify-full'

export interface ConnectionSummary {
  id: string
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  database: string
  /** SQLite 数据库文件绝对路径；其他类型为空 */
  filePath: string
  /** MongoDB 连接串（不含密码）；其他类型为空 */
  mongoUri: string
  env: Environment
  /** 自定义分组；为空时按 env 归组 */
  group: string
  readonly: boolean
  /** MySQL / PostgreSQL 的 TLS 模式；其他类型恒为 disable */
  tlsMode: TlsMode
  /** CA 证书 PEM 文本；仅 verify-* 使用，公共材料，可随连接导出 */
  tlsCa: string
  /** SSH 主机公钥 SHA-256 指纹，格式 `SHA256:<base64>`；空表示尚未固定 */
  hostKeyFingerprint: string
  credentialRotatedAt?: string
  hasSecret: boolean
  hasPrivateKey: boolean
  createdAt: string
  updatedAt: string
}

export interface ConnectionInput {
  id?: string
  /** 编辑时提交打开表单时的连接修订，避免覆盖另一个窗口的更改。 */
  expectedUpdatedAt?: string
  /** 整组替换本机凭据，空项不会复用。 */
  rotateCredentials?: boolean
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  password?: string
  /** SSH 私钥（PEM），仅保存时传入，永不回传渲染层 */
  privateKey?: string
  passphrase?: string
  database: string
  /** SQLite 数据库文件绝对路径；其他类型忽略 */
  filePath?: string
  /** MongoDB 连接串（不含密码）；其他类型忽略 */
  mongoUri?: string
  env: Environment
  group?: string
  readonly: boolean
  /** MySQL / PostgreSQL 的 TLS 模式；缺省 disable */
  tlsMode?: TlsMode
  /** CA 证书 PEM 文本；verify-* 必填 */
  tlsCa?: string
  /** SSH 主机公钥指纹；保存后用于固定主机身份 */
  hostKeyFingerprint?: string
}

export interface TestConnectionResult {
  ok: boolean
  message: string
  latencyMs?: number
}

/** SSH 主机公钥探测结果：只读取 host key，不做认证。 */
export interface SshProbeResult {
  ok: boolean
  message: string
  /** `SHA256:<base64>` */
  fingerprint?: string
  algorithm?: string
}

/** 连接配置导入导出：不包含 id、密码、私钥与时间戳。 */
export interface ConnectionPortable {
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  database: string
  /** SQLite 数据库文件路径（导出时会写入文件，迁移到其他机器需重新选择） */
  filePath?: string
  /** MongoDB 连接串（不含密码） */
  mongoUri?: string
  env: Environment
  group: string
  readonly: boolean
  /** TLS 模式与 CA 是公共材料，随连接导出 */
  tlsMode?: TlsMode
  tlsCa?: string
  hostKeyFingerprint?: string
}

export interface ConnectionExportResult {
  saved: boolean
  path?: string
  count: number
}

export interface ConnectionImportResult {
  imported: number
  skipped: number
}
