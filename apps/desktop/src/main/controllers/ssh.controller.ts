import type { IpcMain } from 'electron'
import type {
  BatchMetricsInput,
  SshConnectInput,
  SshDownloadInput,
  SshListDirInput,
  SshLocalListDirInput,
  SshMkdirInput,
  SshPickLocalFilesInput,
  SshResizeInput,
  SshSessionInput,
  SshSftpDownloadInput,
  SshSftpUploadInput,
  SshTunnelCloseInput,
  SshTunnelInput,
  SshUploadInput,
  SshWriteInput
} from '../../shared/api'
import {
  batchMetrics,
  connect,
  disconnect,
  download,
  listDir,
  listLocalDir,
  metrics,
  metricsHistory,
  mkdir,
  pickLocalFiles,
  probeHostKey,
  resize,
  sftpDownload,
  sftpUpload,
  upload,
  write
} from '../services/ssh.service'
import { closeTunnel, listTunnels, openTunnel } from '../services/tunnel.service'

export function registerSshController(ipc: IpcMain): void {
  ipc.handle('ssh:connect', (event, input: SshConnectInput) => connect(input, event.sender))
  ipc.handle('ssh:write', (event, input: SshWriteInput) => write(input, event.sender.id))
  ipc.handle('ssh:resize', (event, input: SshResizeInput) => resize(input, event.sender.id))
  ipc.handle('ssh:disconnect', (event, input: SshSessionInput) => disconnect(input, event.sender.id))
  ipc.handle('ssh:listDir', (event, input: SshListDirInput) => listDir(input, event.sender.id))
  ipc.handle('ssh:upload', (event, input: SshUploadInput) => upload(input, event.sender.id))
  ipc.handle('ssh:download', (event, input: SshDownloadInput) => download(input, event.sender.id))
  ipc.handle('ssh:mkdir', (event, input: SshMkdirInput) => mkdir(input, event.sender.id))
  ipc.handle('ssh:listLocalDir', (_event, input?: SshLocalListDirInput) => listLocalDir(input))
  ipc.handle('ssh:pickLocalFiles', (_event, input?: SshPickLocalFilesInput) => pickLocalFiles(input))
  ipc.handle('ssh:sftpUpload', (event, input: SshSftpUploadInput) => sftpUpload(input, event.sender))
  ipc.handle('ssh:sftpDownload', (event, input: SshSftpDownloadInput) =>
    sftpDownload(input, event.sender)
  )
  ipc.handle('ssh:metrics', (event, input: SshSessionInput) => metrics(input, event.sender.id))
  ipc.handle('ssh:metricsHistory', (event, input: SshSessionInput) =>
    metricsHistory(input, event.sender.id)
  )
  ipc.handle('ssh:openTunnel', (event, input: SshTunnelInput) => openTunnel(input, event.sender.id))
  ipc.handle('ssh:closeTunnel', (event, input: SshTunnelCloseInput) =>
    closeTunnel(input.id, event.sender.id)
  )
  ipc.handle('ssh:listTunnels', (event) => listTunnels(event.sender.id))
  ipc.handle('ssh:batchMetrics', (_event, input: BatchMetricsInput) => batchMetrics(input))
  ipc.handle('ssh:probeHostKey', (_event, input: { host?: unknown; port?: unknown }) =>
    probeHostKey(input)
  )
}
