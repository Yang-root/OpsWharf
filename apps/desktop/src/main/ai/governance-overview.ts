import type { AiAuditRecord, GovernanceOverview } from '../../shared/api'
import { readConnections } from '../models/connection.repository'
import { listSecretIds } from '../models/secret.store'
import { readAuditSample } from './audit-export'

const day=86400000
export function summarizeGovernance(entries:AiAuditRecord[],rotations:(string|undefined)[],partial=false,at=Date.now()):GovernanceOverview {
  const calls=entries.filter(e=>{
    const t=Date.parse(e.at)
    return e.source==='agent' && (e.tool.startsWith('ops_') || e.tool==='agent:prompt') && t<=at && t>at-day
  })
  const durations=calls.map(c=>c.durationMs).sort((a,b)=>a-b)
  const failures=calls.filter(c=>c.status==='error').length
  const denied=calls.filter(c=>c.approval==='denied').length
  const throttled=calls.filter(c=>c.error?.startsWith('限流')).length
  const manual=calls.filter(c=>{
    try {
      const r=JSON.parse(c.args??'{}')
      return [r.status,r.recovery].some(x=>['manual_takeover','unknown','rollback_failed'].includes(x))
    } catch {return false}
  }).length
  const p95Ms=durations[Math.ceil(calls.length*0.95)-1]??null
  const dates=rotations.map(x=>Date.parse(x??''))
  const overdue=dates.filter(t=>t<=at-90*day).length
  const unknownAge=dates.filter(t=>!Number.isFinite(t) || t>at).length
  const alerts:string[]=[]
  if(manual) alerts.push('有未确认或需人工接管的回执，请按任务编号核对现场')
  if(calls.length>=10 && failures/calls.length>=0.2) alerts.push('失败占比达到 20%，请查看审计中的失败原因')
  if(calls.length>=10 && p95Ms!==null && p95Ms>=60000) alerts.push('P95 耗时达到 60 秒，含审批等待时间')
  if(throttled>=3) alerts.push('限流达到 3 次，请检查重复任务')
  if(overdue || unknownAge) alerts.push('请在连接编辑页核对超过 90 天或日期未知的本机凭据')
  return {at,partial,calls:calls.length,failures,denied,throttled,manual,p95Ms,overdue,unknownAge,alerts}
}

export async function governanceOverview() {
  const [sample,connections,keys]=await Promise.all([readAuditSample(),readConnections(),listSecretIds()])
  return summarizeGovernance(sample.entries,connections.filter(c=>keys.has(c.id) || keys.has(c.id+':privateKey'))
    .map(c=>c.credentialRotatedAt),sample.partial)
}
