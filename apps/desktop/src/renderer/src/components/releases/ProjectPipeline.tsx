import { useEffect,useState } from 'react'
import type { ProjectApi,ProjectPlan,ProjectReport,ProjectRequest,ProjectSpec } from '@shared/contracts/project-release'
import type { ReleaseTicket } from '@shared/api'
import { ENV_LABEL,toMessage } from './releaseUtils'

const button='btn btn-secondary h-8 px-3 text-[12px]'
const primary='btn btn-primary h-8 px-3 text-[12px]'
const field='field min-w-0 text-[12px]'
const states={running:'进行中',blocked:'已阻止',manual_takeover:'需人工接管',rejected:'已拒绝',succeeded:'已验证',rolled_back:'发布失败，已恢复'}
const progress={running:'进行中',passed:'通过',failed:'失败',skipped:'跳过',pending:'等待'}
type Container=Awaited<ReturnType<ProjectApi['containers']>>[number]
function Evidence({plan}:{plan:ProjectPlan}) {
  return <div className="space-y-2 rounded-xl border border-line bg-panel p-3">
    <strong>{plan.rollbackOf?'恢复':'发布'} · {plan.spec.name} · {ENV_LABEL[plan.spec.env]} · {plan.spec.targetName}</strong>
    <p className="break-all">{plan.spec.targetId} {plan.spec.namespace} · {plan.request.version} · 观察 {plan.windowSec} 秒</p>
    {plan.artifacts.map((a,i)=><p key={i} className="break-all font-mono">{a}</p>)}
    <p>{plan.autoRollback?'确认失败自动恢复至 '+plan.previous?.version:'失败需人工核对'}
      {plan.request.ticketId && ' · 工单 '+plan.request.ticketId}</p>
    <ol className="space-y-1">{plan.steps.map(s=><li key={s.id} className="flex gap-3">
      <span className="w-24 shrink-0">{s.label}</span>
      <b className={s.status==='failed'?'text-danger':s.status==='passed'?'text-success':'text-muted'}>{progress[s.status]}</b>
      <span className="min-w-0 flex-1 break-all text-muted">{s.evidence}</span>
    </li>)}</ol>
    <p className="break-all font-mono text-[11px] text-muted">计划 {plan.planHash}</p>
  </div>
}

export function ProjectPipeline({tickets,changed,openTickets}:{tickets:ReleaseTicket[];changed:()=>void;openTickets:(id?:string)=>void}) {
  const [open,setOpen]=useState(false)
  const [targets,setTargets]=useState<ProjectSpec[]>([])
  const [targetId,setTarget]=useState('')
  const [containers,setContainers]=useState<Container[]>([])
  const [index,setIndex]=useState('')
  const [version,setVersion]=useState('')
  const [ticketId,setTicket]=useState('')
  const [reason,setReason]=useState('')
  const [confirm,setConfirm]=useState('')
  const [plan,setPlan]=useState<ProjectPlan>()
  const [history,setHistory]=useState<ProjectReport[]>([])
  const [selected,setSelected]=useState('')
  const [error,setError]=useState('')
  const [verification,setVerification]=useState<ProjectReport>()
  const [busy,setBusy]=useState(false)
  const [now,tick]=useState(Date.now)
  const target=targets.find(t=>t.targetId===targetId)
  const kube=target?.method==='k8s'
  const item=index===''?undefined:containers[Number(index)]
  const api=window.api.projects
  const active=history.some(r=>r.status==='running')
  const row=history.find(r=>r.runId===selected)??history[0]

  function clear() { setPlan(undefined);setConfirm('');setError('');setVerification(undefined) }
  async function run(action:()=>Promise<void>) {
    if (busy) return
    setBusy(true);clear()
    try { await action() } catch(e) { setError(toMessage(e)) }
    finally { setBusy(false) }
  }
  async function reload() {
    const [list,rows]=await Promise.all([api.targets(),api.history()])
    setTargets(list);setHistory(rows);setContainers([]);setIndex('');setTicket('')
  }
  useEffect(()=>{
    if (!open || (!busy && !active && !plan)) return
    const timer=setInterval(()=>{
      tick(Date.now())
      if (busy || active) void api.history().then(setHistory).catch(()=>{})
    },1000)
    return ()=>clearInterval(timer)
  },[open,busy,active,plan])
  function request():ProjectRequest {
    if (!target) throw Error('请选择目标')
    return {targetId,env:target.env,revision:target.revision,version:version.trim(),...(ticketId && {ticketId}),
      ...(kube && item && {deployment:item.deployment,uid:item.uid,container:item.container})}
  }
  const eligible=tickets.filter(t=>t.status==='approved' && (kube ? t.applicationId.startsWith('k8s-') &&
    t.connectionId===(target?.connectionId??targetId) : t.applicationId===targetId && t.imageTag===version.trim()))
  async function execute(p:ProjectPlan) {
    const result=await api.execute({planId:p.planId,planHash:p.planHash,confirmedName:confirm})
    setSelected(result.runId)
    setHistory(await api.history())
    changed()
  }
  return <details className="shrink-0 rounded-xl border border-line bg-panel p-3 text-[12px]" onToggle={e=>{
    setOpen(e.currentTarget.open)
    if (e.currentTarget.open && !busy) void run(reload)
  }}>
    <summary className="cursor-pointer font-medium">项目上线流水线 <span className="ml-2 font-normal text-muted">计划 · 审批 · 健康与观察 · 恢复</span></summary>
    {open && <div className="mt-3 space-y-3">
      <fieldset disabled={busy} className="space-y-2">
        <div className="flex gap-2">
          <select aria-label="项目发布目标" className={field+' flex-1'} value={targetId} onChange={e=>{
            clear();setTarget(e.target.value);setVersion('');setTicket('');setContainers([]);setIndex('')
          }}>
            <option value="">选择已保存应用或可写集群</option>
            {targets.map(t=><option key={t.targetId} value={t.targetId}>{ENV_LABEL[t.env]} · {t.method} · {t.name} · {t.targetName} {t.namespace} · {t.targetId}</option>)}
          </select>
          <button className={button} onClick={()=>void run(reload)}>刷新目标和历史</button>
        </div>
        {!targets.length && !busy && <p className="text-muted">请先保存发布应用，或在基础设施中纳管可写集群。</p>}
        {target && <>
          {kube && <div className="flex gap-2">
            <button className={button} onClick={()=>void run(async()=>{setIndex('');setContainers(await api.containers(target))})}>读取工作负载</button>
            <select aria-label="发布容器" className={field+' flex-1'} value={index} onChange={e=>{clear();setIndex(e.target.value);setTicket('')}}>
              <option value="">选择 Deployment 和容器</option>
              {containers.map((c,i)=><option key={i} value={i}>{c.deployment} / {c.container} · {c.image}</option>)}
            </select>
          </div>}
          <div className="flex flex-wrap gap-2">
            <input aria-label="项目发布版本" className={field+' flex-1'} placeholder={kube?'完整镜像及版本':'镜像 tag'} value={version}
              onChange={e=>{clear();setVersion(e.target.value);setTicket('')}} />
            {target.env==='prod' && <>
              <select aria-label="项目审批工单" className={field+' max-w-56'} value={ticketId} onChange={e=>{clear();setTicket(e.target.value)}}>
                <option value="">选择已批准工单</option>
                {eligible.map(t=><option key={t.id} value={t.id}>{t.applicationName} · {t.imageTag} · {t.id}</option>)}
              </select>
              <button className={button} onClick={()=>openTickets(kube?undefined:targetId)}>审批工单</button>
            </>}
            <button className={primary} disabled={!version.trim() || (kube&&!item) || (target.env==='prod'&&!ticketId)}
              onClick={()=>void run(async()=>{setPlan(await api.plan(request()));tick(Date.now())})}>生成上线计划</button>
          </div>
          {kube && target.env==='prod' && <div className="flex gap-2">
            <input className={field+' flex-1'} aria-label="集群上线原因" placeholder="申请生产变更的原因" value={reason} onChange={e=>setReason(e.target.value)}/>
            <button className={button} disabled={!item||!reason.trim()||!version.trim()} onClick={()=>void run(async()=>{
              await api.ticket(request(),reason);changed();openTickets()
            })}>申请集群工单</button>
          </div>}
        </>}
        {plan && <>
          <Evidence plan={plan}/>
          <div className="flex flex-wrap items-center gap-2">
            {plan.spec.env==='prod' && <input className={field+' flex-1'} aria-label="生产目标确认" value={confirm}
              onChange={e=>setConfirm(e.target.value)} placeholder={'输入 '+plan.spec.targetName+' 确认生产目标'}/>}
            <button className={primary} disabled={now>=plan.expiresAt || (plan.spec.env==='prod' && confirm!==plan.spec.targetName)}
              onClick={()=>void run(()=>execute(plan))}>{plan.rollbackOf?'审批并恢复':'审批并上线'}</button>
            <span>{now>=plan.expiresAt?'计划已过期，请重新生成':'剩余 '+Math.ceil((plan.expiresAt-now)/1000)+' 秒'}</span>
          </div>
        </>}
      </fieldset>
      {busy && <p role="status">正在处理，请等待当前步骤完成…</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {row && <div className="space-y-2 border-t border-line pt-2">
        <label>上线记录
          <select aria-label="项目运行记录" className={field+' mt-1 w-full'} value={row.runId} onChange={e=>{clear();setSelected(e.target.value)}}>
            {history.map(r=><option key={r.runId} value={r.runId}>{new Date(r.startedAt).toLocaleString()} · {r.spec.name} · {r.request.version} · {states[r.status]}</option>)}
          </select>
        </label>
        <p className="break-all">{row.summary} · 运行编号 {row.runId}</p>
        <p className="break-all text-muted">{row.releaseId && '发布 '+row.releaseId} {row.deployId && '部署 '+row.deployId}
          {row.rollbackOf && '恢复来源 '+row.rollbackOf} {row.recovery?.releaseId && '恢复发布 '+row.recovery.releaseId}</p>
        <Evidence plan={row}/>
        {row.status==='succeeded' && <button className={button} disabled={busy} onClick={()=>void run(async()=>{
          setVerification(await api.verify(row.runId))
        })}>只读复验现场</button>}
        {verification?.runId===row.runId && verification.recheck &&
          <p className={verification.recheck.ok?'text-success':'text-danger'}>{verification.recheck.summary}</p>}
        {row.previous && !row.rollbackOf && ['succeeded','manual_takeover'].includes(row.status) &&
          <button className={button} disabled={busy} onClick={()=>void run(async()=>{
            setPlan(await api.rollback(row.runId));tick(Date.now())
          })}>预检恢复至 {row.previous.version}</button>}
      </div>}
    </div>}
  </details>
}
