import type { IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import { progressTo } from './task-progress'
import { observeProgress } from '../services/task-progress'

it('只发给尚未关闭的请求窗口，仅含计数，无敏感字段', () => {
  const send = vi.fn(), isDestroyed = vi.fn(() => false)
  const event = { sender: { send, isDestroyed } } as unknown as IpcMainInvokeEvent
  const request = '01234567-0123-4123-8123-012345678901'
  expect(progressTo(event, undefined)).toBeUndefined()
  expect(progressTo(event, 'invalid')).toBeUndefined()
  const notify = observeProgress(progressTo(event, request), 2)
  const sample = { ok: false, error: 'private', name: 'target' }
  notify([sample])
  isDestroyed.mockReturnValue(true)
  notify([sample, sample])
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith('tasks:progress', request, {
    processed: 1, total: 2, failed: 1, skipped: 0, warnings: 0, uncertain: 0, reviewed: 0
  })
})
