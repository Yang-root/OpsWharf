import type { AlertRule, AlertNotification } from '../../../../shared/api'
import { scopedAlerts } from '../../../../shared/trend-data'
import { findInspectionTemplate } from '../../../services/inspection-templates'
import { normalizeAlertRuleInput } from '../../../services/alert.model'
import { listAlertRules, listNotifications, markNotificationsRead, removeAlertRule, saveAlertRule } from '../../../services/alert.service'
import { feishu } from '../../../services/feishu.service'
import { hash, requireValid, verified, visible, type Bound, type Capability } from './contract'

function notification(a:AlertNotification) {
  const {id,connectionId,createdAt,read,ruleId,metric,operator,threshold,value,severity,runId,taskId} = a
  return {id,connectionId,createdAt,read,ruleId,metric,operator,threshold,value,severity,runId,taskId,ruleName:visible(a.ruleName)}
}
async function notifications(ctx:Bound, id?:string) {
  const items = scopedAlerts((await listNotifications()).items,ctx.targets.map(c => c.id))
  if (!id) return items
  const match = items.find(a => a.id === id)
  requireValid(match,'范围内未找到该通知')
  return [match]
}
async function rules(ctx:Bound) {
  return (await listAlertRules()).filter(r => r.connectionIds.length &&
    r.connectionIds.every(id => ctx.targets.some(c => c.id === id)))
}
function rule(r:AlertRule) {
  const {id,templateId,connectionIds,metric,operator,threshold,cooldownMinutes,severity,enabled,updatedAt} = r
  return {id,name:visible(r.name),templateId,connectionIds,metric,operator,threshold,cooldownMinutes,severity,enabled,updatedAt,revision:hash(r)}
}
async function channel() {
  const res = await feishu.state()
  requireValid(res.ok,'飞书配置不可用')
  const {configured,enabled,alert,recovery,inspection,fault,diagnosis,independent,minimum,revision,mutedUntil} = res.state
  return {configured,enabled,alert,recovery,inspection,fault,diagnosis,independent,minimum,revision,mutedUntil}
}
export const alerts:Capability[] = [
  {page:'alerts',action:'alerts.list',params:'id? connectionId?',description:'授权连接通知列表，按通知 id 查看触发值、阈值和来源编号',
    read:async (p,ctx) => {
      if (p.connectionId) ctx.target(p.connectionId)
      return (await notifications(ctx,p.id)).filter(a => !p.connectionId || a.connectionId === p.connectionId).map(notification)
    }},
  {page:'alerts',action:'alerts.ack',params:'id',description:'确认单条通知为已读，保留事件及原始证据',
    prepare:async (p,ctx) => {
      const [a] = await notifications(ctx,p.id)
      requireValid(!a.read && a.connectionId)
      return {ids:[a.connectionId],before:notification(a),after:{read:true},commit:async () => {
        const saved = (await markNotificationsRead([a.id])).items.find(n => n.id === a.id)
        requireValid(saved?.read && saved.connectionId === a.connectionId)
        return verified(notification(saved),a.id)
      }}
    }},
  {page:'alerts',action:'alerts.rules',params:'',description:'列出完整授权的连接级告警规则',read:async (_,ctx) => (await rules(ctx)).map(rule)},
  {page:'alerts',action:'alerts.ruleSave',params:'id? name templateId connectionIds metric operator threshold cooldownMinutes severity enabled',
    description:'新建或更新连接级规则。metric 为 runFailureCount/rowCount/memoryPercent/diskPercent/load1/loadPerCpu，operator 为 gt/gte/lt/lte，severity 为 warning/critical',
    prepare:async (p,ctx) => {
      const old = p.id ? (await rules(ctx)).find(r => r.id === p.id) : undefined
      requireValid(!p.id || old)
      const template = findInspectionTemplate(p.templateId)
      requireValid(template && p.connectionIds.every(id => ctx.target(id).type === template.type))
      const input = normalizeAlertRuleInput(p,template.type)
      return {ids:[...new Set([...(old?.connectionIds ?? []),...input.connectionIds])],before:old ? rule(old) : null,after:input,
        commit:async () => {
          const saved = await saveAlertRule({...input,id:p.id},old)
          const actual = (await rules(ctx)).find(r => r.id === saved.id)
          requireValid(actual && hash(normalizeAlertRuleInput(actual,template.type)) === hash(input))
          return verified(rule(actual),saved.id)
        }}
    }},
  {page:'alerts',action:'alerts.ruleRemove',params:'id',description:'删除所选连接规则及其冷却记录',
    prepare:async (p,ctx) => {
      const old = (await rules(ctx)).find(r => r.id === p.id)
      requireValid(old)
      return {ids:old.connectionIds,before:rule(old),after:null,commit:async () => {
        await removeAlertRule(p.id,old)
        requireValid(!(await listAlertRules()).some(r => r.id === p.id))
        return verified({removed:true})
      }}
    }},
  {page:'alerts',action:'alerts.channel',admin:true,params:'',description:'飞书全局配置状态及最近投递状态，不含地址、消息或凭据',
    read:async () => {
      const res = await feishu.state()
      requireValid(res.ok)
      return {...await channel(),history:res.state.history.slice(0,10).map(({id,kind,status,at}) => ({id,kind,status,at}))}
    }},
  {page:'alerts',action:'alerts.channelSave',admin:true,params:'enabled? alert? recovery? inspection? fault? diagnosis? independent? severity? muteMinutes?',
    description:'修改已配置的全局飞书渠道。通知开关为布尔值，severity 为 warning/critical。静默 muteMinutes 为 15/60/480/1440，0 解除。影响所有环境',
    prepare:async p => {
      const before = await channel()
      requireValid(before.configured && Object.keys(p).length && (p.muteMinutes === undefined || [0,15,60,480,1440].includes(p.muteMinutes)))
      const {severity,muteMinutes,...changes} = p
      const {configured:_configured,mutedUntil:_until,...options} = before
      const after = {...options,...changes,minimum:severity ?? before.minimum,muteMinutes}
      requireValid(['warning','critical'].includes(after.minimum) && (!after.recovery || after.alert) &&
        (!after.enabled || after.alert || after.inspection || after.fault || after.diagnosis))
      return {before,after,env:'prod',commit:async () => {
        const res = await feishu.save(after)
        requireValid(res.ok)
        const actual = await channel()
        requireValid(actual.revision !== before.revision && actual.revision === res.state.revision &&
          actual.mutedUntil === res.state.mutedUntil && Object.entries(after).every(([k,v]) =>
            k === 'revision' || k === 'muteMinutes' || actual[k as keyof typeof actual] === v))
        return verified(actual)
      }}
    }},
  {page:'alerts',action:'alerts.channelTest',admin:true,params:'',description:'向已配置的飞书机器人发送一条固定测试消息，按本次投递编号核验',
    prepare:async () => {
      const before = await channel()
      requireValid(before.configured)
      return {before,after:{testMessages:1},env:'prod',commit:async () => {
        let id:string | undefined
        const res = await feishu.test(before.revision,value => { id = value })
        requireValid(id && res.ok && res.state.revision === before.revision)
        const entry = res.state.history.find(d => d.id === id && d.kind === 'test')
        requireValid(entry)
        return {verified:entry.status === 'sent',result:{id,status:entry.status,at:entry.at}}
      }}
    }}
]
