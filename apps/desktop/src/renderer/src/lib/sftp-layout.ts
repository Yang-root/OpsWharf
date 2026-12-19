export const SFTP_MIN = 260
export const SFTP_MAX = 960
const TERMINAL_MIN = 160
const HANDLE = 3

/** 单栏偏好不受展开、临时拖动和窗口尺寸变化影响。 */
export function sftpLayout(single: number, open: boolean, dragged: number | null, available: number) {
  const minWidth = open ? 360 : SFTP_MIN
  const maxWidth = Math.max(minWidth, Math.min(SFTP_MAX, Math.floor(available) - TERMINAL_MIN - HANDLE))
  const desired = open ? dragged ?? Math.max(760, single) : single
  return { minWidth, maxWidth, displayWidth: Math.max(minWidth, Math.min(maxWidth, Math.round(desired))) }
}
