import { buildAlertTrend, buildRunTrend, scopedAlerts, scopedRuns } from '../../../../shared/trend-data'
import { listDashboard } from '../../../services/dashboard.service'
import { listScheduledRuns } from '../../../services/scheduler.service'
import { listNotifications } from '../../../services/alert.service'
import { METRICS } from '../../../../shared/insights'
import { createDraft } from '../../../services/insights.model'
import { collectLogs, insightsService } from '../../../services/insights.service'
import { listDiagnosisPlaybooks } from '../../../services/diagnosis.service'
import { verified, hash, requireValid, visible, type Bound, type Capability } from './contract'

export function trendScope(ctx:Bound, days = 7, id?:string) {
  requireValid(days === 7 || days === 14 || days === 30)
  const connectionIds = id ? [ctx.target(id).id] : ctx.targets.map(c => c.id)
  requireValid(connectionIds.length,'请先选择连接')
  return { connectionIds, days:days as 7|14|30 }
}

export const observability: Capability[] = [
  {page:'dashboard',action:'dashboard.health', params:'connectionId?',description:'按连接汇总最近 200 次任务中的最近采样、未读告警与看板卡片。历史状态不等于实时健康',
    read:async (p,ctx) => {
      const {connectionIds} = trendScope(ctx,7,p.connectionId)
      const [board,runs,alerts] = await Promise.all([listDashboard(),listScheduledRuns({limit:200}),listNotifications()])
      return connectionIds.map(connectionId => {
        const run = runs.find(r => r.items.some(i => i.connectionId === connectionId))
        const sample = run?.items.find(i => i.connectionId === connectionId)
        const unread = alerts.items.filter(a => a.connectionId === connectionId && !a.read)
        return {connectionId,latest:run && sample ? {id:run.id,at:run.finishedAt,ok:sample.ok,templateId:run.templateId} : null,
          status:unread.length || sample?.ok === false ? 'attention' : sample ? 'last_sample_ok' : 'unknown',
          unread:unread.length,critical:unread.filter(a => a.severity === 'critical').length,
          widgets:board.widgets.filter(w => w.connectionId === connectionId).map(w => ({id:w.id,title:visible(w.title)}))}
      })
    }},
  {page:'trends',action:'trends.report',params:'days? connectionId?',description:'近 7/14/30 天任务与告警图表、异常日。仅统计最近 200 条中完整授权的批次，可用 ops_module_open 打开同范围趋势图',
    read:async (p,ctx) => {
      const {connectionIds,days} = trendScope(ctx,p.days,p.connectionId)
      const [r,a] = await Promise.allSettled([listScheduledRuns({limit:200}),listNotifications({limit:200})])
      const now = new Date()
      const runs = r.status === 'fulfilled' ? buildRunTrend(scopedRuns(r.value,connectionIds),days,now) : null
      const alerts = a.status === 'fulfilled' ? buildAlertTrend(scopedAlerts(a.value.items,connectionIds),days,now) : null
      const abnormalDays = (runs?.labels ?? alerts?.labels ?? []).filter((_,i) =>
        runs?.series.some(s => ['failed','partial'].includes(s.key) && s.values[i]) ||
        alerts?.series.some(s => s.key === 'critical' && s.values[i]))
      return {ok:!!runs && !!alerts,at:now.toISOString(),days,connectionIds,runs,alerts,abnormalDays,
        note:'null 表示该来源读取失败。跳过没有目标明细及跨范围的任务。异常日按失败、部分失败或严重告警判断。'}
    }},
  {page:'insights',action:'insights.rules',params:'connectionId',description:'查询目标环境的分析清单、规则阈值与审核状态',
    read:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      return (await insightsService.state()).checklists.filter(l => l.env === c.env).map(l => ({
        id:l.id,name:visible(l.name),version:l.version,approved:l.review?.approve,
        rules:l.rules.map(({metric,operator,threshold,exceptions}) => ({metric,operator,threshold,exceptionCount:exceptions.length}))
      }))
    }},
  {page:'insights',action:'insights.evidence',params:'connectionId id?',description:'按连接和可选清单 id 查询已有报告的观测值、上期对比与异常',
    read:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      return (await insightsService.state()).reports.filter(r => !p.id || r.checklistId === p.id)
        .flatMap(r => r.targets.filter(t => t.connectionId === c.id && t.env === c.env).map(t => ({
          id:r.checklistId,at:r.at,connectionId:c.id,
          results:t.results.map(({metric,status,at,value,previous}) => ({metric,status,at,value,previous}))
        })))
    }},
  {page:'insights',action:'insights.draft',admin:true,params:'connectionId name indicator operator threshold reason',
    description:'为所选连接的环境新建单指标分析清单草稿。operator 为 gte/lt，indicator 可选 '+Object.keys(METRICS).join('/')+'。需另在原页面审核',
    prepare:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      requireValid(Object.hasOwn(METRICS,p.indicator) && METRICS[p.indicator].type === c.type &&
        (p.operator === 'gte' || p.operator === 'lt'))
      const state = await insightsService.state()
      requireValid(!state.checklists.some(l => l.name === p.name && l.env === c.env),'此环境已有同名清单')
      const checked = createDraft({...state,checklists:[...state.checklists]},{
        name:p.name,env:c.env,rules:[{metric:p.indicator,operator:p.operator,threshold:p.threshold,basis:p.reason,exceptions:[]}]
      },ctx.targets)
      const after = {name:checked.name,env:c.env,rules:checked.rules}
      return {ids:[c.id],before:null,after,commit:async () => {
        const item = await insightsService.draft(after)
        const found = (await insightsService.state()).checklists.find(l => l.id === item.id)
        requireValid(found && !found.review && found.name === after.name && found.env === c.env && hash(found.rules) === hash(after.rules))
        return verified({id:item.id,status:'draft'},item.id)
      }}
    }},
  {page:'insights',action:'insights.logs',params:'connectionId unit minutes',
    description:'按已有日志分析服务查询单个 systemd 单元，窗口 5/15/30/60/360/720 分钟。只返回前后窗口次数和错误分组，不返回原文',
    read:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      requireValid(c.type === 'ssh' && [5,15,30,60,360,720].includes(p.minutes))
      const r = await collectLogs({connectionId:c.id,unit:p.unit,minutes:p.minutes,source:'journal'},c.updatedAt)
      return {connectionId:c.id,at:r.at,current:r.current,previous:r.previous,truncated:r.truncated,
        incomplete:!!r.context.gaps.length || r.skippedLines > 0 || r.truncated,
        patterns:r.patterns.slice(0,20).map(x => ({group:hash(x.pattern).slice(0,12),error:x.error,
          current:x.current,previous:x.previous,first:x.first,last:x.last}))}
    }},
  {page:'diagnosis',action:'diagnosis.templates',params:'',description:'列出内置诊断剧本。执行使用 ops_run_diagnosis',read:async () => listDiagnosisPlaybooks()}
]
