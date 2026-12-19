export interface SshConnectInput {
  connectionId: string
  cols: number
  rows: number
  /** 渲染进程预生成的订阅标识，用于接收早于 connect 返回的输出 */
  token: string
}

export interface SshConnectResult {
  sessionId: string
  sftpAvailable: boolean
  homePath: string | null
}

export interface SshWriteInput {
  sessionId: string
  data: string
}

export interface SshResizeInput {
  sessionId: string
  cols: number
  rows: number
}

export interface SshSessionInput {
  sessionId: string
}

export interface SshDataEvent {
  token: string
  data: string
}

export interface SshCloseEvent {
  token: string
  reason: string
}

export interface SshListDirInput {
  sessionId: string
  path: string
}

export interface SshDirEntry {
  name: string
  type: 'dir' | 'file' | 'link' | 'other'
  size: number
  modifiedAt: number | null
}

export interface SshListDirResult {
  path: string
  parent: string
  entries: SshDirEntry[]
}

export interface SshMetrics {
  /** free -b 的 available 列，旧系统或未采集时为空。 */
  memoryAvailable?: number | null
  load1: number | null
  load5: number | null
  load15: number | null
  cpuCount: number | null
  memoryUsed: number | null
  memoryTotal: number | null
  diskUsed: number | null
  diskTotal: number | null
  uptimeSeconds: number | null
  /** /proc/net/dev 累计接收字节（排除 lo） */
  netRxBytes: number | null
  /** /proc/net/dev 累计发送字节（排除 lo） */
  netTxBytes: number | null
}

export interface SshUploadInput {
  sessionId: string
  remoteDir: string
}

export interface SshUploadResult {
  saved: boolean
  name?: string
  size?: number
}

export interface SshDownloadInput {
  sessionId: string
  remotePath: string
  name: string
}

export interface SshDownloadResult {
  saved: boolean
  path?: string
}

export interface SshMkdirInput {
  sessionId: string
  remoteDir: string
  name: string
}

export interface SshMkdirResult {
  path: string
}

/** 图形化 SFTP：本地目录条目。 */
export interface SshLocalDirEntry {
  name: string
  type: 'dir' | 'file' | 'link' | 'other'
  size: number
  modifiedAt: number | null
}

export interface SshLocalListDirInput {
  /** 缺省时返回当前用户 home 目录 */
  path?: string
}

export interface SshLocalListDirResult {
  path: string
  parent: string
  home: string
  entries: SshLocalDirEntry[]
  /** 条目超过上限时仅返回前 1000 项 */
  truncated: boolean
}

export interface SshPickLocalFilesInput {
  defaultPath?: string
}

export interface SshPickLocalFilesResult {
  paths: string[]
}

export type SshTransferDirection = 'upload' | 'download'
export type SshTransferStatus = 'done' | 'partial' | 'error'
export type SshTransferProgressStatus = 'running' | SshTransferStatus

export interface SshSftpUploadInput {
  sessionId: string
  remoteDir: string
  localPaths: string[]
  transferId: string
}

export interface SshSftpDownloadInput {
  sessionId: string
  remotePaths: string[]
  localDir: string
  transferId: string
}

export interface SshTransferIssue {
  name: string
  message: string
}

export interface SshSftpTransferResult {
  transferId: string
  direction: SshTransferDirection
  status: SshTransferStatus
  totalFiles: number
  doneFiles: number
  failedFiles: number
  skippedFiles: number
  errors: SshTransferIssue[]
  skipped: SshTransferIssue[]
}

export interface SshSftpTransferEvent {
  transferId: string
  direction: SshTransferDirection
  status: SshTransferProgressStatus
  totalFiles: number
  doneFiles: number
  currentName: string | null
  transferred: number
  total: number
  error?: string
}

export interface SshRemotePathInput {
  sessionId: string
  remotePath: string
}

export interface SshRemoteStatResult {
  path: string
  name: string
  type: 'dir' | 'file' | 'link' | 'other'
  size: number
  modifiedAt: number | null
  accessedAt: number | null
  mode: number
  uid: number
  gid: number
  isSymbolicLink: boolean
  linkTarget: string | null
}

export interface SshRemoteRenameInput {
  sessionId: string
  remotePath: string
  newName: string
}

export interface SshRemoteRenameResult {
  path: string
}

export interface SshRemoteDeleteInput {
  sessionId: string
  remotePaths: string[]
}

export interface SshRemoteDeleteResult {
  deleted: number
  failed: number
  errors: SshTransferIssue[]
}

export interface SshRemoteChmodInput {
  sessionId: string
  remotePath: string
  mode: number
}

export interface SshRemoteChmodResult {
  path: string
  mode: number
}

export interface SshOpenRemoteFileInput {
  sessionId: string
  remotePath: string
}

export interface SshOpenRemoteFileResult {
  /** 下载后的本地临时文件路径 */
  path: string
}

export interface SshTunnelInput {
  connectionId: string
  remoteHost: string
  remotePort: number
  /** 0 表示由系统自动分配 */
  localPort: number
}

export interface SshTunnelInfo {
  id: string
  connectionId: string
  connectionName: string
  remoteHost: string
  remotePort: number
  localPort: number
  createdAt: number
}

export interface SshTunnelCloseInput {
  id: string
}

export interface SshMetricsSample {
  at: number
  load1: number | null
  cpuCount: number | null
  memoryUsed: number | null
  memoryTotal: number | null
  diskUsed: number | null
  diskTotal: number | null
  netRxBps: number | null
  netTxBps: number | null
}

export interface SshMetricsHistory {
  samples: SshMetricsSample[]
  stale?: boolean
}
