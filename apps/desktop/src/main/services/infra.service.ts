import { randomUUID } from 'node:crypto'
import type { InfraAction, InfraJob, InfraRead } from '../../shared/infra'
import { prepareDeployment, readCluster } from './infra.kube'
import { KubectlError } from '../connectors/kubectl-runner'
import {
  ensure, InfraCancelled, InfraError, profileLabel, publicTarget, validateTarget,
  type InfraControl, type InfraTarget
} from './infra.model'
import { createStorage, deleteVersion, describeStorageError, downloadObject, readStorage, uploadObjects } from './infra.s3'

export interface InfraBoundary {
  targets: () => InfraTarget[] | Promise<InfraTarget[]>
  runner?: (id: string) => import('../connectors/kubectl-runner').KubectlRunner
  load: () => Promise<InfraJob[]>
  save: (history: InfraJob[]) => Promise<void>
  approve: (message: string, detail: string) => Promise<boolean>
  chooseUpload: () => Promise<string[]>
  chooseDownload: () => Promise<string | undefined>
}

const actions = {
  scale: '调整副本数',
  image: '更新容器镜像',
  revert: '还原指定字段',
  download: '下载制品',
  upload: '上传制品',
  deleteVersion: '永久删除对象版本'
}

export function restoreJobs(records: InfraJob[]) {
  ensure(Array.isArray(records), '基础设施历史记录格式错误')
  return records.slice(0, 60).map((job): InfraJob => {
    ensure(job && typeof job.id === 'string' && typeof job.name === 'string' &&
      Object.hasOwn(actions, job.action) && typeof job.target === 'string' && typeof job.detail === 'string',
    '基础设施历史记录损坏')
    if (job.state !== 'pending' && job.state !== 'running') return job
    return { ...job, state: 'unknown', detail: '上次执行中断，未确认最终状态。请核对再操作。\n' + job.detail }
  })
}

function explain(error: unknown, target: InfraTarget) {
  if (error instanceof InfraError || error instanceof KubectlError) return error.message
  if (target.type === 's3') return describeStorageError(error)
  return '未能解析集群结果，请检查 kubectl 配置与资源格式'
}

export function createInfraService(boundary: InfraBoundary) {
  let active = false
  let reading = 0
  let history: Promise<InfraJob[]> | undefined
  const jobs = () => history ??= boundary.load().then(restoreJobs)
  return {
    profiles: async () => (await boundary.targets()).map(publicTarget),
    jobs,
    async read(input: InfraRead) {
      ensure(input && typeof input === 'object' && 'kind' in input, '缺少资源类型')
      const target = validateTarget(await boundary.targets(), input)
      ensure(reading < 2, '有其他查询进行中，请稍后再试')
      reading++
      try {
        if (target.type === 'k8s') return await readCluster(target, input, boundary.runner?.(target.id))
        const client = createStorage(target)
        try { return await readStorage(target, input, client) }
        finally { client.destroy() }
      } catch (error) {
        throw new InfraError(explain(error, target))
      } finally { reading-- }
    },
    async act(input: InfraAction, check?: () => void) {
      ensure(input && typeof input === 'object' && 'action' in input && !('kind' in input), '缺少操作类型')
      const target = validateTarget(await boundary.targets(), input)
      ensure(!active, '已有任务执行中，请在任务记录中查看')
      active = true
      try {
        const records = await jobs()
        const job: InfraJob = {
          id: randomUUID(), action: input.action, profileId: target.id, target: profileLabel(target),
          name: input.name, state: 'pending', detail: '准备中，等待确认', startedAt: new Date().toISOString()
        }
        records.unshift(job)
        if (records.length > 60) records.length = 60
        const audit = async () => {
          try { await boundary.save(records) }
          catch { throw new InfraError('无法保存基础设施操作记录，请检查磁盘或文件权限') }
        }
        const control: InfraControl = {
          confirm: async (detail) => {
            const started = Date.now()
            const allowed = await boundary.approve(actions[input.action] + ' · ' + target.env,
              job.target + '\n\n' + detail)
            if (!allowed) throw new InfraCancelled('已取消，未执行操作')
            ensure(Date.now() - started < 5 * 60_000, '等待确认超过五分钟，请重新操作')
            const current = validateTarget(await boundary.targets(), input)
            ensure(profileLabel(current) === job.target, '目标已变化，请重新操作')
            check?.()
            job.detail = '已确认，等待执行结果\n' + (input.action === 'download' ? input.name : detail)
            job.state = 'running'
            await audit()
            check?.()
          },
          progress: (percent, detail) => {
            job.progress = Math.min(99, Math.floor(percent))
            job.detail = detail
          }
        }
        try {
          if (target.type === 'k8s') {
            const source = input.action === 'revert' ? records.find((j) => j.id === input.jobId &&
              j.profileId === target.id && j.target === job.target && j.name === input.name &&
              (j.state === 'verified' || j.state === 'unknown') && j.change) : undefined
            if (input.action === 'revert') ensure(source, '找不到可核对的同范围记录')
            const prepared = await prepareDeployment(target, input, source?.change, boundary.runner?.(target.id))
            job.change = prepared.change
            await control.confirm(prepared.diff + '\n仅修改上述字段，等待全部副本就绪。失败后需人工核对。')
            job.detail = await prepared.apply()
          } else {
            const client = createStorage(target)
            try {
              if (input.action === 'upload') {
                const paths = await boundary.chooseUpload()
                if (!paths.length) throw new InfraCancelled('已取消选择')
                job.detail = await uploadObjects(client, target, input.name, paths, control)
              } else if (input.action === 'download') {
                const output = await boundary.chooseDownload()
                if (!output) throw new InfraCancelled('已取消下载')
                job.detail = await downloadObject(client, target, input, output, control)
              } else if (input.action === 'deleteVersion') {
                job.detail = await deleteVersion(client, target, input, control)
              } else throw new InfraError('无效的对象操作')
            } finally { client.destroy() }
          }
          job.progress = 100
          job.state = 'verified'
        } catch (error) {
          job.state = error instanceof InfraCancelled ? 'cancelled' : job.state === 'running' ? 'unknown' : 'failed'
          job.detail = explain(error, target) + (job.state === 'unknown' ? '。执行结果未确认，请人工核对，勿重复提交。' : '')
        }
        job.endedAt = new Date().toISOString()
        await audit()
        return job
      } finally { active = false }
    }
  }
}

let shared: ReturnType<typeof createInfraService> | undefined
export function registerInfraService(boundary: InfraBoundary) {
  return shared = createInfraService(boundary)
}
export function registeredInfra() {
  if (!shared) throw Error('基础设施模块尚未就绪')
  return shared
}
