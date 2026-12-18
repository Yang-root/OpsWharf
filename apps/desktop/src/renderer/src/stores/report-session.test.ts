import { it, expect, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { countProgress } from '../../../shared/task-progress'
import { reportSession, type ReportSession } from './report-session'

const session = () => createStore<ReportSession<string>>((set, get) => reportSession(set, get, '执行失败')).getState

it('历史只留五份，查看、清空均不重新执行，错误不显示上次结果', async () => {
  const get = session()
  const read = vi.fn(async () => 'first')
  await get().execute(read)
  for (const name of ['a', 'b', 'c', 'd', 'e']) get().applyReport(name)
  expect(get().history).toEqual(['e', 'd', 'c', 'b', 'a'])
  await get().execute(async () => { throw new Error('离线') })
  expect(get()).toMatchObject({ report: null, error: '离线', progress: null, running: false })
  get().openReport(4)
  expect(get()).toMatchObject({ report: 'a', error: null })
  get().clearHistory()
  expect(get()).toMatchObject({ history: [], report: null })
  expect(read).toHaveBeenCalledTimes(1)
})

it('并发提交只执行一次，迟到进度和报告不覆盖 Agent 打开的报告', async () => {
  const get = session()
  get().applyReport('old')
  let finish!: () => void
  const task = get().execute(notify => new Promise(resolve => {
    notify(countProgress([], 3))
    finish = () => {
      notify(countProgress([{ ok: true }], 3))
      resolve('late')
    }
  }))
  const duplicate = vi.fn()
  await get().execute(duplicate)
  get().openReport(0)
  get().clearHistory()
  expect(duplicate).not.toHaveBeenCalled()
  expect(get()).toMatchObject({ report: null, running: true, progress: { processed: 0 }, history: ['old'] })
  get().applyReport('agent')
  finish()
  await task
  expect(get()).toMatchObject({ report: 'agent', running: false, progress: null, history: ['agent', 'old'] })
})
