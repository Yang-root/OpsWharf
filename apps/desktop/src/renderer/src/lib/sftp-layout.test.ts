import { expect, it } from 'vitest'
import { sftpLayout } from './sftp-layout'

it('首次展开自动加宽，保留更宽偏好，手调与单栏互不覆盖', () => {
  expect(sftpLayout(620, true, null, 1200).displayWidth).toBe(760)
  expect(sftpLayout(880, true, null, 1200).displayWidth).toBe(880)
  expect(sftpLayout(620, true, 310, 1200).displayWidth).toBe(360)
  expect(sftpLayout(620, false, 800, 1200).displayWidth).toBe(620)
})

it('实际工作区收窄时保留终端和拖动条，恢复时重新取用户偏好', () => {
  expect(sftpLayout(620, true, 900, 710).displayWidth).toBe(547)
  expect(sftpLayout(620, true, 900, 1200).displayWidth).toBe(900)
  expect(sftpLayout(620, true, null, 400).displayWidth).toBe(360)
  expect(sftpLayout(620, false, null, 400).displayWidth).toBe(260)
})
