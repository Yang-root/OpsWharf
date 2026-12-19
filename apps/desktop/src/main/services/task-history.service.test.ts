import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listTasks, taskDetail } from './task-history.service'
import type { TaskRef } from '../../shared/task-history'

const db = vi.hoisted(() => ({
  manual: vi.fn(), workflow: vi.fn(), scheduled: vi.fn(),
  fault: vi.fn(), deploy: vi.fn(), release: vi.fn()
}))
vi.mock('../models/workflow.repository', () => ({ readWorkflows: db.workflow }))
vi.mock('../models/runbook.repository', () => ({ readRunbookRuns: db.manual }))
vi.mock('../models/scheduled-task.repository', () => ({ readScheduledRuns: db.scheduled }))
vi.mock('../models/fault.repository', () => ({ listFaultEvents: db.fault }))
vi.mock('../models/deploy.repository', () => ({ listDeployRecords: db.deploy }))
vi.mock('../models/release.repository', () => ({ readReleaseRecords: db.release }))

const shared = { id: 'same-id-123', startedAt: '2026-01-01', connectionName: '主机',
  status: 'succeeded', steps: [], logs: ['secret'], values: { password: 'secret' } }
beforeEach(() => {
  for (const read of Object.values(db)) read.mockReset().mockResolvedValue([])
})

describe('任务查询', () => {
  it('跨来源同号保留独立引用，待核对优先，旧记录不猜分母', async () => {
    db.manual.mockResolvedValue([{ ...shared, runbookId: 'book', runbookName: '检查', status: 'needs-review' }])
    db.workflow.mockResolvedValue([{ ...shared, updatedAt: '2026-02-01', status: 'waiting',
      targets: [{ name: '主机' }, { name: '备机' }] }])
    db.fault.mockResolvedValue([{ ...shared, title: '检查', updatedAt: '2026-03-01', status: 'recovered' }])
    const page = await listTasks()
    expect(page.items.map(x => x.source)).toEqual(['manual', 'workflow', 'fault'])
    expect(page.items[0].progress).toEqual({ total: null, processed: 0 })
    expect(page.items[1]).toMatchObject({ category: 'attention', targets: ['主机','备机'] })
    expect(JSON.stringify(page)).not.toContain('secret')
    expect((await taskDetail({ source: 'workflow', id: shared.id }))?.row.source).toBe('workflow')
  })
  it('异常来源不影响同名跨环境记录，不向前端转发错误原文', async () => {
    db.scheduled.mockRejectedValue(Error('secret'))
    db.fault.mockResolvedValue(['test','prod'].map(env => ({ ...shared, env, id: env,
      title: '同名', updatedAt: '2026-01-01', status: 'waiting-confirm' })))
    const page = await listTasks()
    expect(page.unavailable).toEqual(['scheduled'])
    expect(page.items.map(r => r.env)).toEqual(['prod','test'])
    expect(JSON.stringify(page)).not.toContain('secret')
    expect(db.scheduled).toHaveBeenCalledWith(true)
  })
  it('定时运行查完整编号，部分失败不报成功，删除后不回退到近似结果', async () => {
    const row = { ...shared, taskName: '', taskId: 't', status: 'partial',
      items: [{ name: '主机', ok: false, message: 'secret' }] }
    db.scheduled.mockResolvedValue([row])
    const ref = { source: 'scheduled', id: shared.id } as const
    const detail = await taskDetail(ref)
    expect(detail?.row.category).toBe('failed')
    expect(JSON.stringify(detail)).not.toContain('secret')
    expect(await taskDetail({ ...ref, id: shared.id.slice(0,8) })).toBeNull()
    db.scheduled.mockResolvedValue([{ ...row, id: shared.id + '2' }])
    expect(await taskDetail(ref)).toBeNull()
  })
  it('关联部署与发布，健康失败和命令完成分开，隐藏日志和参数', async () => {
    db.deploy.mockResolvedValue([{ ...shared, project: 'shop', version: 1, healthStatus: 'failed' }])
    db.release.mockResolvedValue([{ ...shared, project: 'shop', applicationName: '商城', deployVersion: 1, deployId: shared.id, id: 'r' }])
    const ref = { source: 'deploy', id: shared.id } as const
    const rel = { source: 'release', id: 'r' } as const
    const page = await listTasks()
    expect(page.items.find(x => x.source === 'deploy')).toMatchObject({ category: 'failed' })
    expect((await taskDetail(rel))?.row.related).toEqual([ref])
    const detail = await taskDetail(ref)
    expect(detail?.row.related).toEqual([rel])
    expect(JSON.stringify(detail)).not.toContain('secret')
    db.release.mockRejectedValue(Error('secret'))
    expect((await taskDetail(ref))?.lines).toContain('发布关联读取失败')
  })
  it('通过部署版本关联核验和回滚，拒绝错误版本，命令完成不能推断业务正常', async () => {
    const deploy = { ...shared, version: 2, project: 'shop', connectionId: 'h', healthStatus: 'failed',
      steps: [{ id: 'deploy', status: 'succeeded' }] }
    const release = { ...shared, id: 'r', connectionId: 'h', project: 'shop', deployVersion: 2,
      applicationName: '商城', applicationId: 'app', deployId: shared.id }
    const run = { ...shared, mode: 'release', sshId: 'h', project: 'shop', id: 'w', targets: [],
      steps: [{ kind: 'deployment', status: 'succeeded', deployId: shared.id, receipt: { version: 2 } }] }
    db.deploy.mockResolvedValue([deploy])
    db.release.mockResolvedValue([release, { ...release, id: 'rollback', deployId: 'new', rollbackOf: 'r' }])
    db.workflow.mockResolvedValue([run])
    const ref = { source: 'release', id: 'r' } as const
    const workflow = { source: 'workflow', id: 'w' } as const
    const detail = await taskDetail(ref)
    expect(detail?.lines).toEqual(expect.arrayContaining(['部署命令 · 已完成','健康检查 · 失败',expect.stringContaining('业务验证 · 未知')]))
    expect(detail?.row.related).toContainEqual(workflow)
    expect(detail?.row.related).toContainEqual({source:'release', id:'rollback'})
    expect((await taskDetail({source:'release', id:'rollback'}))?.row.related).toContainEqual(ref)
    expect((await taskDetail(workflow))?.row.related).toContainEqual(ref)
    db.deploy.mockResolvedValue([{ ...deploy, version: 3 }])
    expect((await taskDetail(workflow))?.row.related).toBeUndefined()
    expect((await taskDetail(ref))?.row.related).not.toContainEqual(workflow)
    expect((await taskDetail(ref))?.lines).toContain('部署目标或版本不一致，未关联')
  })
  it('发布后观察失败不计入最近完成', async () => {
    db.release.mockResolvedValue([{ ...shared, project: 'shop', applicationName: '商城', deployId: 'd',
      observation: { status: 'failed' } }])
    expect((await listTasks()).items[0]).toMatchObject({ category: 'failed', state: '已完成 · 观察失败' })
  })
  it('先排序再限制来源数量', async () => {
    db.workflow.mockResolvedValue(Array.from({length: 201}, (_, i) => ({
      ...shared, id: String(i), targets: [], status: i === 200 ? 'waiting' : 'cancelled'
    })))
    const page = await listTasks()
    expect(page.items).toHaveLength(200)
    expect(page.items[0].id).toBe('200')
    expect(page.items[1].category).toBe('stopped')
    expect(page.limited).toEqual(['workflow'])
  })
  it.each(['inspection', 'diagnosis', '__proto__', 'constructor', { invalid: true }])('拒绝非法或窗口来源 %s', async source => {
    await expect(taskDetail({ source, id: 'x' } as TaskRef)).rejects.toThrow('任务引用无效')
    expect(db.scheduled).not.toHaveBeenCalled()
  })
})
