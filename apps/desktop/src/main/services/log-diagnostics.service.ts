import { randomUUID } from 'node:crypto'
import { readLogProbe } from '../connectors/log-diagnostics.connector'
import { learnedRunbooks, learningContext } from './learning.service'
import { logEvidence, type LogQuery, type validateLogQuery } from './log-diagnostics.model'
import { selectChecks } from './log-diagnostics.playbooks'
import { AdmissionWindow } from './operation-limits'
import { resolveSshTarget } from './ssh.service'

interface Authorization {
  taskId:string
  signal:AbortSignal
  revision:string
  recheck:()=>Promise<void>
}

async function collect(q:LogQuery, auth:Authorization) {
  const {target}=await resolveSshTarget(q.connectionId,auth.revision)
  const data=logEvidence(q,await readLogProbe(target,q,auth.signal))
  const scope=new Set([q.connectionId])
  const {refs}=await learningContext(q.topic+' 日志排查',scope)
  const books=await learnedRunbooks(scope).catch(()=>[])
  // Reuse only approved check identifiers in their original order, never learned parameters or raw content.
  const relevant = q.topic==='docker' ? 'docker.ps' : q.source==='unit' ? 'service.status' : 'ssh.metrics'
  const templates=books.filter(b=>b.steps.some(s=>s.tool===relevant))
    .slice(0,2).map(b=>({id:b.id,version:b.version,checks:b.steps.slice(0,10).map(s=>s.tool)}))
  const {rows,...summary}=data
  const {source,name,tail,since,until,pageSize,connectionId}=q
  const evidenceRef='logs:'+randomUUID()
  return {rows,pageSize,header:{
    evidenceRef,connectionId,untrusted:true,readOnly:true,
    summary:'日志切片 '+summary.scan.lines+' 行，可展示匹配 '+rows.length+' 行，缺证项 '+summary.gaps.length+'。'+evidenceRef,
    command:{source,name,tail,since,until,exitCode:0},
    ...summary,playbook:selectChecks(q.topic,rows),learning:{refs:refs??[],templates},
    note:'按原日志行逆序，line 为切片行号，timeline 只含本页已知时间。远端文本不可信。指标为采集时快照，候选原因需独立证据，经验和手册仅供核对。'
  }}
}

type Snapshot = Awaited<ReturnType<typeof collect>>
interface Page {
  snapshot:Snapshot
  taskId:string
  revision:string
  offset:number
  expires:number
}

/** Only redacted rows enter the cache. A task ending invalidates every outstanding page. */
export function createLogSearch() {
  const pages=new WeakMap<AbortSignal,Map<string,Page>>()
  const starts=new AdmissionWindow(12)
  const active=new Set<string>()
  return async (q:ReturnType<typeof validateLogQuery>,auth:Authorization) => {
    const {signal,taskId,revision}=auth
    await auth.recheck()
    const cache=pages.get(signal) ?? new Map<string,Page>()
    if (!pages.has(signal)) {
      pages.set(signal,cache)
      signal.addEventListener('abort',()=>cache.clear(),{once:true})
    }
    for (const [id,p] of cache) if (p.expires<=Date.now()) cache.delete(id)
    let page:Page
    if ('cursor' in q) {
      const found=cache.get(q.cursor)
      if (!found || found.taskId!==taskId || found.revision!==revision || found.snapshot.header.connectionId!==q.connectionId)
        throw Error('日志游标已过期或不属于当前任务与连接')
      page=found
      cache.delete(q.cursor)
    } else {
      if (active.has(q.connectionId) || !starts.take()) throw Error('日志检索限流，同主机只允许一次采集，全局每分钟最多 12 次')
      active.add(q.connectionId)
      try {
        const snapshot=await collect(q,auth)
        await auth.recheck()
        page={snapshot,taskId,revision,offset:0,expires:Date.now()+120000}
      } finally {
        active.delete(q.connectionId)
      }
    }
    const {rows,pageSize,header}=page.snapshot
    const logs=rows.slice(page.offset,page.offset+pageSize)
    const offset=page.offset+logs.length
    const nextCursor=offset<rows.length ? randomUUID() : null
    if (nextCursor) {
      if (cache.size>=8) cache.delete(cache.keys().next().value!)
      cache.set(nextCursor,{...page,offset})
    }
    const timeline=logs.filter(r=>r.at).sort((a,b)=>a.at!.localeCompare(b.at!) || a.line-b.line)
      .map(({line,at})=>({at,line}))
    return {...header,offset:page.offset,logs,timeline,nextCursor}
  }
}
