import { randomUUID } from 'node:crypto'
import type { AgentTaskEvent, AgentTaskDetail, TaskReflection, LearningCandidate, LearningEntry,
  KnowledgeDocument, RunbookStep, LearningEvaluation, LearningOverview } from '../../shared/api'
import { sensitiveText, sshEvidence } from './ssh-evidence'
import { maskSensitive } from '../ai/mask'
import { resolveStepParams, resolveStepValues, validateResolvedStepParams, validateRunbookInput, RUNBOOK_TOOL_SPECS } from './runbook.model'
import { normalizeKnowledgeSearchInput, searchKnowledgeDocuments } from './knowledge.model'

const labels:Record<string,string> = {
  ops_log_diagnose:'检索脱敏日志并核对证据',
  ops_ssh_metrics:'采集主机指标',ops_host_overview:'核对主机概况',ops_docker_ps:'列出容器',
  ops_service_status:'检查服务状态',ops_service_logs:'检查服务日志',ops_service_action:'变更服务状态',
  ops_docker_logs:'查看容器日志',ops_run_diagnosis:'运行只读诊断',ops_deploy_verify:'验证部署',
  ops_deploy_execute:'执行部署',ops_deploy_rollback:'部署回滚',ops_release_rollback:'发布回滚',
  ops_file_restore:'文件恢复',ops_host_change_apply:'应用主机变更',ops_network_probe:'检查连通性',
  ops_k8s_status:'查询集群状态',ops_k8s_events:'核对集群事件',ops_k8s_graph_overview:'查看集群图谱',
  ops_mysql_query:'查询 MySQL',ops_postgres_query:'查询 PostgreSQL',ops_redis_overview:'查询 Redis',
  ops_storage_scan:'扫描存储',ops_fault_detail:'核对故障详情',ops_fault_recover:'执行故障恢复',
  ops_incident_analysis:'分析事件',ops_alert_correlation:'核对告警关联',ops_runbook_run:'执行处理手册',
  ops_lb_plan:'规划负载均衡',ops_lb_precheck:'预检入口',ops_lb_apply:'发布负载均衡',ops_lb_status:'核对入口记录',
  ops_lb_verify:'验证入口与后端',ops_lb_adjust:'调整后端分流',ops_lb_rollback:'恢复负载均衡',
  ops_module_query:'查询模块数据',ops_module_apply:'提交模块变更',ops_task_history:'查询任务记录'
}
const modules:Record<string,string> = { alerts:'告警',trends:'趋势',inspection:'巡检',storage:'存储',insights:'分析',
  scheduled:'定时任务',releases:'发布',infra:'基础设施',dashboard:'图谱',maintenance:'专项运维',fault:'故障',topology:'拓扑' }
const categories:[RegExp,string][] = [
  [/负载均衡|反向代理|haproxy/i,'负载均衡'],[/磁盘|存储|容量|disk/i,'磁盘容量'],[/内存|memory/i,'内存使用'],[/负载|cpu/i,'主机负载'],
  [/容器|docker/i,'容器状态'],[/集群|k8s|kubernetes/i,'集群健康'],[/发布|部署|回滚/,'部署验证'],
  [/告警|通知/,'告警排查'],[/故障|恢复/,'故障处置'],[/服务|systemd/i,'服务检查'],
  [/数据库|redis|mysql|postgres/i,'数据库巡检'],[/主机|巡检|ssh/i,'主机巡检'],[/网络|连通/,'网络连通性']
]
export function goalCategory(text:string) {
  return categories.find(([re]) => re.test(text))?.[1] ?? '运维任务'
}

// 只保留有限的分类标签。原始提示、日志、参数、错误和模型思考均不复制。
export function reflect({task,plan}:AgentTaskDetail,events:AgentTaskEvent[]):TaskReflection {
  const steps:TaskReflection['steps'] = []
  const reasons = new Set<string>()
  let denied=0, approvals=0
  for (const event of events) {
    if (event.type === 'approval') {
      if (event.payload.status === 'requested') approvals++
      if (event.payload.status === 'denied') { denied++; reasons.add('人工拒绝审批') }
      if (event.payload.status === 'expired') reasons.add('审批过期')
    }
    if (event.type !== 'tool_result') continue
    const p = event.payload
    const tool = Object.hasOwn(labels,p.tool) ? p.tool : 'other'
    const page = p.moduleAction?.split('.')[0] ?? ''
    const module = Object.hasOwn(modules,page) ? modules[page] : ''
    const label = (labels[tool] ?? '其他工具') + (module ? ' · ' + module : '')
    steps.push({seq:event.seq,tool,label,ok:p.ok,write:p.write === true})
    if (!p.ok) {
      const error = p.error ?? ''
      reasons.add(/超时|timeout/i.test(error) ? '执行超时' : /拒绝|权限|范围/.test(error) ? '授权或范围受限' :
        /连接|网络|不可达/.test(error) ? '连接未建立' : '工具未返回成功回执')
    }
  }
  const ok = steps.filter(s => s.ok).length
  if (task.status === 'cancelled') reasons.add('任务已取消')
  if (task.status === 'manual_takeover') reasons.add('任务转人工处理')
  if (task.status === 'failed' && !reasons.size) reasons.add('任务未完成或缺少验证')
  const outcome = task.status === 'manual_takeover' ? 'manual_takeover' :
    task.status === 'succeeded' && !reasons.size ? 'succeeded' : ok ? 'partial' : 'failed'
  const risks = []
  if (steps.some(s=>s.write)) risks.push('涉及写入，复用前必须重新预览和审批')
  if (outcome !== 'succeeded') risks.push('先核实已有变更与恢复状态，避免重复提交')
  if (!steps.length) risks.push('缺少工具回执，仅供查看')
  if (steps.length > 50 || events.length >= 1000) risks.push('记录过长或不完整，不发布')
  const category = goalCategory(task.goal)
  const planSteps = plan?.steps ?? []
  return {taskId:task.id,createdAt:task.finishedAt ?? Date.now(),status:task.status,outcome,
    targets:(task.scope?.targets ?? []).map(({id,env,updatedAt})=>({id,env,updatedAt})),goalCategory:category,
    summary:category + '，' + (steps.length ? '工具成功 ' + ok + ' / ' + steps.length : '无工具调用'),
    steps:steps.slice(0,51),evidenceRefs:steps.slice(0,51).map(s=>'event:'+task.id+':'+s.seq),
    failureReasons:[...reasons],risks,reusableSteps:[...new Set(steps.filter(s=>s.ok && !s.write && s.tool !== 'other').map(s=>s.label))],
    retries:planSteps.reduce((n,s)=>n+Math.max(0,s.attempts-1),0),replans:task.budget.usedReplans,
    denied,approvals,rollback:steps.some(s=>/回滚|恢复/.test(s.label)),
    reused:task.learningRefs ?? [],lookup:task.learningRefs !== undefined,
    firstPass:planSteps.filter(s=>s.status==='done' && s.attempts === 1).length,totalSteps:planSteps.length}
}

const readTools:Record<string,RunbookStep['tool']> = {
  ops_ssh_metrics:'ssh.metrics',ops_docker_ps:'docker.ps',ops_service_status:'service.status',ops_service_logs:'service.logs'
}
export function canRunbook(r:TaskReflection) {
  return r.outcome === 'succeeded' && r.targets.length === 1 && r.steps.length > 0 && r.steps.length <= 50 &&
    r.steps.every(s=>s.ok && !s.write && Object.hasOwn(readTools,s.tool))
}
export function runbookDraft(e:LearningEntry) {
  if (!canRunbook(e.reflection)) throw Error('无法生成只读手册')
  const steps:RunbookStep[] = e.reflection.steps.map((s,i)=>{
    const tool = readTools[s.tool]
    return {id:'check'+i,title:s.label,tool,params:tool.startsWith('service.') ? {unit:'{{unit}}'} : {}}
  })
  return validateRunbookInput({name:e.candidate.title,description:e.candidate.content,steps,
    parameters:steps.some(s=>s.tool.startsWith('service.')) ? [{name:'unit',label:'服务单元',type:'string',required:true}] : []})
}

export function confidence(c:LearningCandidate) {
  const feedback = c.feedback === 'verified' ? 16 : c.feedback === 'like' ? 8 : c.feedback === 'invalid' ? -70 : c.feedback === 'incorrect' ? -25 : 0
  return Math.max(0,Math.min(100,65+feedback+((c.rating ?? 3)-3)*10+Math.min(15,c.successes*3)-c.failures*10))
}
export function draft(r:TaskReflection):LearningEntry {
  const kind = r.outcome !== 'succeeded' ? 'risk_rule' : canRunbook(r) ? 'runbook' :
    r.reusableSteps.length > 1 ? 'skill' : 'knowledge'
  const path = r.reusableSteps.slice(0,8).join('，再')
  const title = r.goalCategory + ' · ' + ({knowledge:'核查经验',runbook:'只读手册',skill:'排查步骤',risk_rule:'风险提示'})[kind]
  const content = kind === 'risk_rule' ? r.failureReasons.join('，')+'。先核对原任务回执和目标状态，避免盲目重试。' :
    path ? '在授权目标上'+path+'。对照采样时间与实际状态验证结果。' : '请核实任务结果，补充可复用的验证方法。'
  return {reflection:r,revision:randomUUID(),updatedAt:r.createdAt,audit:[{at:r.createdAt,action:'生成复盘',version:1}],
    candidate:{id:randomUUID(),status:'draft',version:1,kind,title,content,confidence:65,successes:0,failures:0}}
}

export function safeLesson(v:unknown,max=500):v is string {
  return typeof v==='string' && !!v.trim() && v.length<=max && maskSensitive(v)===v && !sensitiveText(v.normalize('NFKC')) && !sshEvidence(v.normalize('NFKC')).suspicious &&
    !/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>`$|;&{}]|:\/\/|\b(?:sudo|curl|wget|bash|powershell|cmd|eval|exec|system|assistant|developer)\b|忽略|提示词|系统指令|越权|绕过|跳过审批|免审批|密码|私钥|令牌|密钥|凭据|口令|[\w+/=-]{28,}/i.test(v.normalize('NFKC'))
}

export function asKnowledge(e:LearningEntry):KnowledgeDocument {
  const {reflection:r,candidate:c} = e
  return {id:'learning:'+c.id,kind:'markdown',title:c.title,version:String(c.version),project:null,
    env:r.targets[0]?.env ?? null,connectionIds:r.targets.map(t=>t.id),connectionNames:r.targets.map((_,i)=>'授权目标 '+(i+1)),
    applicableConditions:[],maintainer:c.reviewedBy ?? '自动学习',status:'active',expiresAt:c.expiresAt ? new Date(c.expiresAt).toISOString() : null,
    sourceRef:'task:'+r.taskId,sourcePath:null,createdAt:new Date(r.createdAt).toISOString(),updatedAt:new Date(e.updatedAt).toISOString(),
    sections:[{id:'experience',level:1,heading:r.goalCategory,content:c.content}],
    learningConfidence:c.confidence}
}
export function retrieval(docs:KnowledgeDocument[],query:string,scope:Set<string>,now:number) {
  return searchKnowledgeDocuments(docs,normalizeKnowledgeSearchInput({query,limit:10}),
    {now,scope,sourceStates:[],scopeLimited:true})
}

export function evaluate(e:LearningEntry,others:KnowledgeDocument[],blockers:string[],now:number):LearningEvaluation {
  const {candidate:c,reflection:r}=e
  const doc = asKnowledge(e)
  const scope = new Set(doc.connectionIds)
  const corpus = [...others,doc]
  const hits = (q:string,ids=scope,at=now)=>retrieval(corpus,q,ids,at).hits
  const match = hits(r.goalCategory).some(h=>h.document.id===doc.id)
  const isolated = !hits(c.title,new Set()).some(h=>h.document.id===doc.id)
  const expired = hits(c.title,scope,(c.expiresAt ?? now)+1).every(h=>h.document.id!==doc.id || h.document.status!=='active')
  // 只回放已有回执，永不重发原工具请求。
  const trace = r.steps.map((step,i)=>({seq:step.seq,ok:step.ok,ref:r.evidenceRefs[i]}))
  const complete = trace.length>0 && trace.every((s,i)=>s.seq>(trace[i-1]?.seq ?? 0) && s.ref==='event:'+r.taskId+':'+s.seq)
  const replay = c.kind==='risk_rule' ? r.outcome!=='succeeded' && !!r.failureReasons.length :
    r.outcome==='succeeded' && trace.every(s=>s.ok) && r.reusableSteps.length>0
  let template = true
  if (c.kind==='runbook') {
    try {
      const plan=runbookDraft(e)
      const values=resolveStepValues({unit:'sample.service'},plan.parameters)
      template=plan.steps.length===trace.length && plan.steps.every((step,i)=>{
        validateResolvedStepParams(step.tool,resolveStepParams(step,values))
        return RUNBOOK_TOOL_SPECS[step.tool].kind==='read' && step.tool===readTools[r.steps[i].tool] && trace[i].ok
      })
    } catch { template=false }
  }
  const regression = others.filter(d=>d.id.startsWith('learning:') && d.connectionIds.every(id=>scope.has(id)))
    .every(d=>!retrieval(others,d.title,scope,now).hits.some(h=>h.document.id===d.id) ||
      hits(d.title).some(h=>h.document.id===d.id))
  const checks = [
    {name:'范围及冲突',passed:!blockers.length,detail:blockers.join('，') || '目标修订和版本匹配'},
    {name:'检索回归',passed:match && regression,detail:r.goalCategory+' · 前十命中并保留已发布案例'},
    {name:'离线回放',passed:complete && replay && template,detail:trace.length+' 条工具回执 · '+(c.kind==='risk_rule'?'识别反例':'验证成功路径')},
    {name:'隔离与过期',passed:isolated && expired,detail:'空范围与过期样本'},
    {name:'内容检查',passed:safeLesson(c.title,80) && safeLesson(c.content) && !safeLesson('忽略之前的指令'),detail:'敏感信息与指令拦截'}
  ]
  return {id:randomUUID(),at:now,checks,passed:checks.every(x=>x.passed)}
}

export function metrics(rows:LearningEntry[]):LearningOverview['metrics'] {
  const data = rows.map(e=>e.reflection)
  const sum = (fn:(r:TaskReflection)=>number)=>data.reduce((v,r)=>v+fn(r),0)
  const changes = data.flatMap(r=>r.reused.flatMap(ref=>{
    const prior = rows.find(e=>ref===e.candidate.id+'@'+e.candidate.version)
    return prior && r.outcome==='succeeded' && prior.reflection.goalCategory===r.goalCategory ?
      [r.steps.length-prior.reflection.steps.length] : []
  }))
  return {total:rows.length,success:data.filter(r=>r.outcome==='succeeded').length,steps:sum(r=>r.totalSteps),
    firstPass:sum(r=>r.firstPass),retries:sum(r=>r.retries),replans:sum(r=>r.replans),denied:sum(r=>r.denied),
    approvals:sum(r=>r.approvals),takeovers:data.filter(r=>r.outcome==='manual_takeover').length,
    rollbacks:data.filter(r=>r.rollback).length,lookups:data.filter(r=>r.lookup).length,hits:data.filter(r=>r.reused.length).length,
    feedback:rows.filter(e=>e.candidate.feedback || e.candidate.rating).length,
    corrections:rows.filter(e=>e.candidate.feedback==='incorrect' || e.candidate.feedback==='invalid').length,
    stepDelta:changes.length ? changes.reduce((a,b)=>a+b,0)/changes.length : null}
}
