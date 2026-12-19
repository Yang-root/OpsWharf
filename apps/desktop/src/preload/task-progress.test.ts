import { expect, it, vi } from 'vitest'
import type { DesktopApi } from '../shared/api'
import { countProgress } from '../shared/task-progress'

const mock = vi.hoisted(() => ({
  invoke: vi.fn(), expose: vi.fn(),
  handlers: new Set<(...args: unknown[]) => void>()
}))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: mock.expose },
  ipcRenderer: {
    invoke: mock.invoke,
    on: (_channel: string, fn: (...args: unknown[]) => void) => mock.handlers.add(fn),
    removeListener: (_channel: string, fn: (...args: unknown[]) => void) => mock.handlers.delete(fn)
  }
}))

it('并发请求按编号隔离，成功、异常均解除订阅，无回调不改变原参数', async () => {
  await import('./index')
  const api = mock.expose.mock.calls[0][1] as DesktopApi
  const input = { templateId: 'example', connectionIds: ['a'] }
  const one = vi.fn(), two = vi.fn()
  let finish!: () => void
  mock.invoke.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    .mockRejectedValueOnce(new Error('失败'))
  const a = api.inspection.run(input, one)
  const b = api.diagnosis.run({ playbookId: 'host-group' }, two)
  const id = mock.invoke.mock.calls[0][2]
  expect(id).toHaveLength(36)
  expect(mock.handlers.size).toBe(2)
  const counts = countProgress([{ ok: false }])
  for (const fn of mock.handlers) fn({}, id, counts)
  expect(one).toHaveBeenCalledWith(counts)
  expect(two).not.toHaveBeenCalled()
  await expect(b).rejects.toThrow('失败')
  expect(mock.handlers.size).toBe(1)
  finish()
  await a
  expect(mock.handlers.size).toBe(0)
  await api.inspection.run(input)
  expect(mock.invoke).toHaveBeenLastCalledWith('inspection:run', input)
})
