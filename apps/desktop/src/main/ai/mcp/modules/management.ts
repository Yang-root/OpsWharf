import { readMaintenance } from '../../../models/maintenance.repository'
import { runMaintenance, updateLease, withMaintenance } from '../../../services/maintenance.service'
import { validateLease, validateRequest } from '../../../services/maintenance.model'
import { getApplication, saveReleaseApplication, listReleaseApplications, createReleaseTicket, listReleaseTickets,
  cancelReleaseTicket, listReleaseFreezeWindows, saveReleaseFreezeWindow, removeReleaseFreezeWindow } from '../../../services/release.service'
import { assertTagAllowed, assertWebhookPort, validateFreezeWindow, validateReleaseApplication, validateReleaseTicketInput } from '../../../services/release.model'
import { saveReleaseWebhookConfig } from '../../../services/release.webhook'
import { readReleaseWebhookConfig } from '../../../models/release.repository'
import type { MaintenanceReport } from '../../../../shared/maintenance'
import type { ReleaseApplication } from '../../../../shared/api'
import { requireValid, verified, visible, type Capability } from './contract'

const reportInfo = (r:MaintenanceReport) => ({ id:r.id,kind:r.kind,startedAt:r.startedAt,
  findings:r.findings.slice(0,40).map(f => ({state:f.state,label:visible(f.label)})) })
const appInfo = (a:ReleaseApplication) => ({ id:a.id, name:visible(a.name), project:a.project,
  autoRollback:a.autoRollback,verifyImages:a.verifyImages,updatedAt:a.updatedAt })
async function webhook() {
  // 现有配置接口会补发令牌，预览和查询只能读取仓储。
  const { enabled, port, remoteEnabled,updatedAt } = await readReleaseWebhookConfig()
  return { enabled,port,remoteEnabled,updatedAt }
}
export const management: Capability[] = [
  { page:'maintenance',action:'maintenance.history',params:'connectionId',description:'当前连接和修订对应的专项检查记录',
    read:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      return (await readMaintenance()).reports.filter(r => r.series === r.kind + ':' + c.id + ':' + c.updatedAt)
        .slice(0,10).map(reportInfo)
    } },
  ...['database','connectivity','capacity','certificates','drift','restore','failover','provision','accounts','patches']
    .map((kind):Capability => {
      const local = !['database','connectivity'].includes(kind)
      return { page:'maintenance',action:'maintenance.' + kind,admin:local,
        params:local ? kind === 'provision' ? 'days' : '' : 'connectionId',
        description:'执行原专项检查并保存报告。文件仅从本地窗口选择，restore 和 failover 为隔离演练，provision 创建限期本地测试副本',
        prepare:async (p,ctx) => {
          const input = validateRequest({kind, days:p.days,exceptions:[],connectionId:p.connectionId,
            updatedAt:local ? undefined : ctx.target(p.connectionId).updatedAt})
          return { before:null,after:input, ids:local ? [] : [p.connectionId], commit:() => withMaintenance(async () => {
            ctx.check()
            const r = await runMaintenance(input,ctx.check)
            if (!r) return { verified:false,result:'已取消选择' }
            const state = await readMaintenance()
            const ok = state.reports.some(x => x.id === r.id) && r.findings.length > 0 &&
              !r.findings.some(f => ['failed','unknown'].includes(f.state))
            return { verified:ok,result:reportInfo(r),id:r.id }
          }) }
        }
      }
    }),
  { page:'maintenance',action:'maintenance.leases',params:'',admin:true,description:'查看隔离测试库有效期和保护状态',
    read:async () => (await readMaintenance()).leases.map(({id,revision,expiresAt,protected:keep}) => ({id,revision,expiresAt,keep})) },
  { page:'maintenance',action:'maintenance.lease',params:'id operation',admin:true,description:'隔离副本 verify、protect、unprotect、renew 或 reclaim，回收已到期副本需再次本地确认',
    prepare:async (p,ctx) => {
      const lease = (await readMaintenance()).leases.find(l => l.id === p.id)
      requireValid(lease && p.operation !== 'reveal')
      const input = validateLease({id:p.id,revision:lease.revision,action:p.operation})
      return { before:{ id:lease.id, revision:lease.revision, expiresAt:lease.expiresAt, protected:lease.protected },
        after:input,commit:() => withMaintenance(async () => {
          ctx.check()
          const state = await updateLease(input,ctx.check)
          const current = state.leases.find(l => l.id === input.id)
          const verified = input.action === 'reclaim' ? !current : current?.revision === input.revision + 1 &&
            (input.action !== 'verify' || state.reports[0]?.findings.every(f => !['failed','unknown'].includes(f.state)))
          return { verified,result:{ id:input.id,revision:current?.revision,protected:current?.protected,expiresAt:current?.expiresAt } }
        }) }
    } },
  { page:'releases',action:'releases.create',params:'connectionId name project image',description:'按单容器镜像仓库名创建 Compose 应用，版本来自 IMAGE_TAG，不执行部署，不启用生产 Webhook',
    prepare:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      requireValid(c.type === 'ssh' && /^[a-z0-9][a-z0-9._/-]{0,149}$/.test(p.image) && !p.image.includes('..'))
      requireValid(!(await listReleaseApplications()).some(a => a.env === c.env && (a.name === p.name ||
        (a.connectionId === c.id && a.project === p.project))), '存在同名应用或项目，请核对')
      const input = validateReleaseApplication({ name:p.name, project:p.project, description:'',env:c.env,
        connectionId:c.id, composeContent:'services:\n  app:\n    image: "' + p.image + ':${IMAGE_TAG}"\n',
        artifactEnvKey:'IMAGE_TAG',envVars:[],health:{type:'compose',windowMs:60000,intervalMs:3000},
        autoRollback:false,webhookProd:false,verifyImages:false,tagPatterns:[],registry:null })
      return { before:null,after:input,ids:[c.id],commit:async () => {
        const a = await saveReleaseApplication(input)
        const current = await getApplication(a.id)
        requireValid(current.project === p.project && current.connectionId === c.id && current.composeContent === input.composeContent)
        return verified(appInfo(current),a.id)
      } }
    } },
  { page:'releases',action:'releases.edit',params:'id name? autoRollback? verifyImages?',description:'修改应用名称、自动回滚或镜像核验，保留 Compose 和现有凭据',
    prepare:async (p,ctx) => {
      const a = await getApplication(p.id)
      requireValid(ctx.target(a.connectionId).env === a.env && Object.keys(p).length > 1)
      const patch = {name:p.name ?? a.name,autoRollback:p.autoRollback ?? a.autoRollback,verifyImages:p.verifyImages ?? a.verifyImages}
      const input = validateReleaseApplication({ ...a,...patch })
      return { before:appInfo(a),after:{ ...patch,name:visible(patch.name) },ids:[a.connectionId],commit:async () => {
        await saveReleaseApplication(input)
        const current = await getApplication(a.id)
        requireValid(current.name === patch.name && current.autoRollback === patch.autoRollback && current.verifyImages === patch.verifyImages)
        return verified(appInfo(current),a.id)
      } }
    } },
  { page:'releases',action:'releases.ticket',params:'applicationId imageTag reason validHours?',description:'创建待审批工单，不代替审批人，不发布',
    prepare:async (p,ctx) => {
      const a = await getApplication(p.applicationId)
      requireValid(ctx.target(a.connectionId).env === a.env)
      const input = validateReleaseTicketInput({applicationId:a.id,imageTag:p.imageTag,reason:p.reason,validHours:p.validHours})
      assertTagAllowed(input.imageTag,a.tagPatterns)
      return { before:appInfo(a),after:input,ids:[a.connectionId],commit:async () => {
        const t = await createReleaseTicket(input)
        requireValid((await listReleaseTickets(a.id)).some(x => x.id === t.id && x.status === 'pending'))
        return verified({ticketId:t.id,status:t.status},t.id)
      } }
    } },
  { page:'releases',action:'releases.cancelTicket',params:'id',description:'撤回待审批或尚未使用的已批准工单',
    prepare:async (p,ctx) => {
      const t = (await listReleaseTickets()).find(x => x.id === p.id)
      requireValid(t && ctx.target(t.connectionId).env === t.env && ['pending','approved'].includes(t.status))
      return { before:{ id:t.id,status:t.status,applicationId:t.applicationId,imageTag:t.imageTag },after:'cancelled',
        ids:[t.connectionId],commit:async () => {
          await cancelReleaseTicket(t.id)
          requireValid((await listReleaseTickets(t.applicationId)).some(x => x.id === t.id && x.status === 'cancelled'))
          return verified({id:t.id,status:'cancelled'},t.id)
        } }
    } },
  { page:'releases',action:'releases.windows',admin:true,params:'',description:'查看环境级冻结窗口',
    read:async () => (await listReleaseFreezeWindows()).map(({reason,...w}) => ({...w,reason:visible(reason)})) },
  { page:'releases',action:'releases.freeze',admin:true,params:'id? env weekdays startTime endTime reason enabled',description:'创建或调整指定环境冻结窗口，weekdays 为 0 至 6 的数字数组',
    prepare:async p => {
      const old = p.id ? (await listReleaseFreezeWindows()).find(w => w.id === p.id) : undefined
      requireValid(!p.id || old?.env === p.env)
      const input = validateFreezeWindow({id:p.id,env:p.env,weekdays:p.weekdays,startTime:p.startTime,endTime:p.endTime,reason:p.reason,enabled:p.enabled})
      return { before:old ? {...old,reason:visible(old.reason)} : null,after:input,env:p.env,commit:async () => {
        const saved = await saveReleaseFreezeWindow(input)
        requireValid((await listReleaseFreezeWindows()).some(w => w.id === saved.id && w.updatedAt === saved.updatedAt))
        return verified({id:saved.id,enabled:saved.enabled},saved.id)
      } }
    } },
  { page:'releases',action:'releases.unfreeze',admin:true,params:'id',description:'删除环境冻结窗口，可能允许后续发布',
    prepare:async p => {
      const old = (await listReleaseFreezeWindows()).find(w => w.id === p.id)
      requireValid(old)
      return { before:{...old,reason:visible(old.reason)},after:null,env:old.env,commit:async () => {
        await removeReleaseFreezeWindow(old.id)
        requireValid(!(await listReleaseFreezeWindows()).some(w => w.id === old.id))
        return verified({removed:old.id})
      } }
    } },
  { page:'releases',action:'releases.webhook',admin:true,params:'',description:'查看发布 Webhook 启停及监听端口，不读取密钥内容到模型', read:webhook },
  { page:'releases',action:'releases.webhookLocal',admin:true,params:'enabled port',description:'配置本机回环发布 Webhook，远程访问和密钥仅在发布中心处理',
    prepare:async p => {
      const before = await webhook()
      requireValid(!before.remoteEnabled,'远程 Webhook 请在发布中心管理')
      const input = {enabled:p.enabled,port:assertWebhookPort(p.port),remoteEnabled:false}
      return { before,after:input,env:'prod',commit:async () => {
        await saveReleaseWebhookConfig(input)
        const current = await webhook()
        requireValid(current.port === p.port && current.enabled === p.enabled && !current.remoteEnabled)
        return verified(current)
      } }
    } }
]
