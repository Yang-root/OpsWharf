import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOpsTools } from './tools'
import { saveScheduledTask, runScheduledTaskNow, listScheduledTasks } from '../../services/scheduler.service'
import { readScheduledTasks, readScheduledRuns } from '../../models/scheduled-task.repository'
import { writeConnections, type StoredConnection } from '../../models/connection.repository'

const mock = vi.hoisted(() => ({ path:'', alert:vi.fn(), metrics:vi.fn() }))
vi.mock('electron', () => new Proxy({
  app:{getPath:() => mock.path}, BrowserWindow:{getAllWindows:() => []}
}, { get:(obj,key) => Reflect.get(obj,key) ?? {} }))
vi.mock('../../services/alert.service', () => ({evaluateAlertsForRun:mock.alert}))
vi.mock('../../services/ssh.service', () => ({readConnectionMetrics:mock.metrics}))

const host: StoredConnection = { id:'one', name:'订单', env:'test', type:'ssh', updatedAt:'v1',
  createdAt:'v1', host:'test.invalid', port:22, username:'test', database:'', readonly:true }
const second = {...host,id:'two'}
const input = {name:'每日检查',templateId:'ssh-host-metrics',connectionIds:['one','two'],
  frequency:'daily',time:'09:00',delivery:'workspace'}
const approve = vi.fn()
let scope: Set<string>
function create(save = saveScheduledTask, denied = false) {
  const tool = createOpsTools({
    scope: () => scope, audit:vi.fn(), requestApproval:approve,
    getPolicy: () => ({deniedWriteTools:denied ? ['ops_create_inspection_plan'] : [],requireProdConfirm:true,subagentEnabled:false}),
    planContext: () => ({save, validate:async () => {}})
  }).find(t => t.name === 'ops_create_inspection_plan')!
  expect(tool.write).toBe(true)
  return tool.handler
}
beforeEach(async () => {
  mock.path = await mkdtemp(join(tmpdir(),'ops082-'))
  scope = new Set(['one','two'])
  approve.mockReset().mockResolvedValue(true)
  mock.alert.mockClear()
  mock.metrics.mockReset().mockResolvedValue({load1:1,cpuCount:2,memoryUsed:0,memoryTotal:100})
  await writeConnections([host,second])
})
afterEach(async () => {
  await rm(mock.path,{recursive:true,force:true})
})

it('并发确认只创建一份，预览可核对，结果只进历史',async () => {
  const submit = create()
  const results = await Promise.allSettled([submit(input),submit({...input,connectionIds:['two','one']})])
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  // 两次请求并发到达，按各自的首个目标核对预览，不依赖审批顺序。
  expect(approve).toHaveBeenCalled()
  for (const [preview] of approve.mock.calls) {
    expect(preview.detail).toMatch(/每天 09:00.*本机时区[\s\S]*工作台/)
    const targets = preview.detail.split('\n').slice(-2).map((line: string) => JSON.parse(line))
    expect(targets[0][2]).toBe(preview.connectionId)
    expect(targets.sort()).toEqual([['test','订单','one'], ['test','订单','two']])
  }
  const tasks = await listScheduledTasks()
  expect(tasks).toHaveLength(1)
  expect([...tasks[0].connectionIds].sort()).toEqual(['one','two'])
  expect(tasks[0]).toMatchObject({cron:'0 9 * * *',workspaceOnly:true,autoFault:false,aiAnalysis:false,catchUp:false})
  expect(mock.metrics).not.toHaveBeenCalled()
  await runScheduledTaskNow(tasks[0].id)
  await vi.waitFor(async () => expect((await readScheduledRuns())[0]?.status).toBe('success'))
  expect(mock.metrics).toHaveBeenCalledTimes(2)
  expect(mock.metrics).toHaveBeenCalledWith('one','v1')
  expect(mock.metrics).toHaveBeenCalledWith('two','v1')
  const [record] = await readScheduledRuns()
  for (const item of record.items) {
    expect(item.hostSample).toMatchObject({source:'ssh-metrics',targetRevision:'v1',missing:expect.stringContaining('磁盘')})
    expect(item).not.toHaveProperty('metrics')
  }
  expect(mock.alert).not.toHaveBeenCalled()
  const history = createOpsTools({scope:() => scope,audit:vi.fn(),requestApproval:approve})
    .find(t => t.name === 'ops_task_history')!
  expect(await history.handler({taskId:tasks[0].id})).toMatchObject({runs:[{status:'success'}]})
})

it('超过五分钟的审批不再提交',async () => {
  vi.useFakeTimers({toFake:['Date']})
  try {
    approve.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now()+301000)
      return true
    })
    await expect(create()({...input,frequency:'weekdays'})).rejects.toThrow('过期')
    expect(await readScheduledTasks()).toHaveLength(0)
  } finally { vi.useRealTimers() }
})

it('周日计划运行前目标变化，保留失败记录且不触达目标',async () => {
  await create()({...input,frequency:'weekly',weekday:7,connectionIds:['one']})
  const [task] = await readScheduledTasks()
  expect(task.cron).toBe('0 9 * * 0')
  await writeConnections([{...host,updatedAt:'v2'}])
  await runScheduledTaskNow(task.id)
  await vi.waitFor(async () => expect((await readScheduledRuns())[0]?.items[0]?.error).toContain('连接已变化'))
  expect(mock.metrics).not.toHaveBeenCalled()
  expect(mock.alert).not.toHaveBeenCalled()
})

it('无效参数、同名不同环境和写策略拒绝均不进入审批',async () => {
  const submit = create()
  for (const patch of [{time:'24:00'},{connectionIds:[]},{delivery:'feishu'},{frequency:'weekly'},
    {autoFault:true},{templateId:'mysql-status'}]) await expect(submit({...input,...patch})).rejects.toThrow()
  await expect(create(saveScheduledTask,true)(input)).rejects.toThrow('禁用')
  await writeConnections([host,{...second,env:'prod'}])
  await expect(submit(input)).rejects.toThrow('环境')
  expect(approve).not.toHaveBeenCalled()
})

it('拒绝、撤权、审批期间目标变化、保存失败均不返回成功',async () => {
  const submit = create()
  approve.mockResolvedValueOnce(false)
  await expect(submit(input)).rejects.toThrow('取消')
  approve.mockImplementationOnce(async () => { scope.delete('two'); return true })
  await expect(submit(input)).rejects.toThrow('变化')
  scope.add('two')
  await expect(create(async () => {throw new Error('存储异常')})(input)).rejects.toThrow('存储异常')
  approve.mockImplementationOnce(async () => {
    await writeConnections([host,{...second,updatedAt:'v2'}])
    return true
  })
  await expect(submit(input)).rejects.toThrow('变更')
  expect(await readScheduledTasks()).toEqual([])
})
