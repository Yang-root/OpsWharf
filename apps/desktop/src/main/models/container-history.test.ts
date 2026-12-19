import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readScheduledRuns, writeScheduledRuns } from './scheduled-task.repository'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path } }))

it('巡检历史保留样本出处，不复制原始容器内容，兼容旧记录', async () => {
  profile.path = await mkdtemp(join(tmpdir(),'ops081-'))
  try {
    const sample = { source:'docker-ps', collectedAt:new Date().toISOString(), targetRevision:'v1', missing:'退出码未知' }
    const items = [{connectionId:'a',containerSample:{...sample,raw:'hidden'}},{connectionId:'b'}]
    await writeFile(join(profile.path,'scheduled-task-runs.json'), JSON.stringify({
      version:1, runs:[{id:'run',taskId:'task',status:'success',items}]
    }))
    await writeScheduledRuns(await readScheduledRuns())
    const [run] = await readScheduledRuns()
    expect(run.items[0].containerSample).toEqual(sample)
    expect(run.items[1].containerSample).toBeUndefined()
  } finally {
    await rm(profile.path, {recursive:true,force:true})
  }
})
