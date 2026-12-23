import { isIPv4 } from 'node:net'
import type { Environment } from '../../shared/api'
import { ensure } from './infra.model'
import { dns } from './kube-workload'

export type Binding = { id:string; revision:string; host:string; env:Environment }
export type Upstream = { id:string; address:string; port:number; weight:number; backup:boolean; disabled:boolean }
export type Sample = { id:string; successes:number; failures:number; errors5xx:number; latencyMs:number }
export type Observation = { start:number; end:number; samples:Sample[] }
export interface LoadBalancerSpec {
  id:string
  name:string
  kind:'nginx'|'haproxy'|'k8s'
  target:{connectionId:string; environmentId:Environment; namespace?:string; serviceName?:string
    listeners:{port:number; protocol:'http'|'https'|'tcp'; tlsRef?:string}[]}
  upstreams:Upstream[]
  algorithm:'round_robin'|'weighted'|'least_connections'|'ip_hash'|'k8s_service'
  healthCheck:{type:'http'|'tcp'; path:string; expectedStatus:number; timeoutMs:number; intervalSec:number; rise:number; fall:number}
  options:{sessionStickiness:'none'|'cookie'|'ip_hash'; ingressClass?:string; hostname?:string; serviceType?:string; targetPort?:number; cpuRequestMilli?:number}
  scaling?:{min:number; max:number; targetMetric:'cpu'; targetValue:number}
}
type Input = Record<string,unknown>
export const planFields = ['kind','name','protocol','port','tlsRef','algorithm','cookie','path','backends',
  'ingressClass','hostname','serviceType','targetPort','min','max','cpu','cpuRequestMilli']
function numberIn(v:unknown,min:number,max:number) {
  ensure(typeof v==='number' && Number.isInteger(v) && v>=min && v<=max,'参数超限，要求整数 '+min+' 至 '+max)
  return v
}
function one<T extends string>(v:unknown,list:readonly T[]):T {
  ensure(typeof v==='string' && list.includes(v as T),'请选择 '+list.join(' / '))
  return v as T
}
export function backendInputs(v:unknown):Input[] {
  ensure(Array.isArray(v) && v.length>=2 && v.length<=16,'请指定 2 至 16 个后端')
  for(const b of v) ensure(b && typeof b==='object' && !Array.isArray(b) &&
    Object.keys(b).every(k=>['connectionId','port','weight','backup'].includes(k)) &&
    typeof b.connectionId==='string' && b.connectionId.length && (b.backup===undefined || typeof b.backup==='boolean'),'后端参数无效')
  return v
}
export function makeSpec(input:Input,bindings:Binding[]):LoadBalancerSpec {
  const [host,...nodes]=bindings
  ensure(host && bindings.every(n=>n.env===host.env),'禁止跨环境编排')
  const {name,tlsRef,ingressClass,hostname}=input
  dns(name)
  ensure(name.length<=40 && Object.keys(input).every(k=>planFields.includes(k)),'名称过长或存在未知字段')
  const kind=one(input.kind,['nginx','haproxy','k8s'])
  const protocol=one(input.protocol,['http','https','tcp'])
  if(protocol==='https') dns(tlsRef)
  else ensure(tlsRef===undefined,'仅 HTTPS 终止可引用证书，透传请选择 TCP')
  const path=input.path===undefined?'/':input.path
  ensure(typeof path==='string' && /^\/[a-zA-Z0-9_/-]{0,100}$/.test(path) && !path.includes('//') &&
    (protocol!=='tcp' || input.path===undefined),'健康路径无效')
  const port=numberIn(input.port,1,65535)
  const spec:LoadBalancerSpec={
    id:'opslb-'+name,name,kind,target:{connectionId:host.id,environmentId:host.env,
      listeners:[{protocol,port,tlsRef:tlsRef as string|undefined}]},
    algorithm:'k8s_service',upstreams:[],options:{sessionStickiness:'none'},
    healthCheck:{type:protocol==='tcp'?'tcp':'http',path,expectedStatus:200,intervalSec:2,timeoutMs:1500,rise:3,fall:3}
  }
  if(kind==='k8s') {
    ensure(!nodes.length && input.algorithm===undefined && input.cookie===undefined && input.backends===undefined,'集群分流由 Service 管理')
    const serviceType=one(input.serviceType===undefined?'ClusterIP':input.serviceType,['ClusterIP','NodePort','LoadBalancer'])
    spec.options={...spec.options,serviceType,targetPort:numberIn(input.targetPort,1,65535)}
    if(input.cpuRequestMilli!==undefined) spec.options.cpuRequestMilli=numberIn(input.cpuRequestMilli,10,4000)
    spec.target.serviceName=spec.id
    if(ingressClass!==undefined || hostname!==undefined || protocol==='https') {
      dns(ingressClass)
      ensure(protocol!=='tcp' && typeof hostname==='string' && hostname.length<=253 && hostname.includes('.'),'请指定 HTTP(S) Ingress 域名与控制器')
      hostname.split('.').forEach(dns)
      Object.assign(spec.options,{ingressClass,hostname})
    }
    const min=numberIn(input.min,2,49)
    spec.scaling={min,max:numberIn(input.max,min+1,50),targetMetric:'cpu',targetValue:numberIn(input.cpu,30,90)}
    return spec
  }
  ensure(planFields.slice(9).every(k=>input[k]===undefined),'代理不接受集群选项')
  const algorithm=one(input.algorithm===undefined?'round_robin':input.algorithm,['round_robin','weighted','least_connections','ip_hash'])
  ensure(input.cookie===undefined || (typeof input.cookie==='boolean' && kind==='haproxy' && protocol!=='tcp' && algorithm!=='ip_hash'),'Cookie 保持要求 HTTP HAProxy')
  spec.algorithm=algorithm
  spec.options.sessionStickiness=input.cookie?'cookie':algorithm==='ip_hash'?'ip_hash':'none'
  const seen=new Set<string>()
  spec.upstreams=backendInputs(input.backends).map((b,i)=>{
    const n=nodes[i], p=numberIn(b.port,1,65535)
    ensure(n && n.id===b.connectionId && isIPv4(n.host) && !/^(0\.|127\.|169\.254\.)/.test(n.host) &&
      Number(n.host.split('.')[0])<224 && !(n.host===host.host && p===port),'后端须为授权 SSH 主机的可路由 IPv4，禁止入口自环')
    ensure(!seen.has(n.host+':'+p),'重复的后端地址和端口')
    seen.add(n.host+':'+p)
    ensure(!(b.backup && kind==='nginx' && algorithm==='ip_hash'),'Nginx ip_hash 不支持备用组')
    return {id:n.id+':'+p,address:n.host,port:p,weight:b.weight===undefined?1:numberIn(b.weight,1,algorithm==='weighted'?100:1),
      backup:b.backup===true,disabled:false}
  })
  ensure(spec.upstreams.some(b=>!b.backup),'至少需要一个主后端')
  return spec
}

export function tune(spec:LoadBalancerSpec,obs:Observation,previous:number,now=Date.now()) {
  ensure(spec.kind!=='k8s' && now-previous>=60000,'调优需间隔 60 秒，集群扩缩交给 HPA')
  ensure(obs.end>=obs.start+4000 && Math.abs(now-obs.end)<30000,'采样过期或窗口不足')
  const next=structuredClone(spec)
  for(const b of next.upstreams) {
    const s=obs.samples.find(x=>x.id===b.id)
    ensure(s && s.successes+s.failures===3,'健康采样不完整')
    if(s.failures===3) b.disabled=true
    if(s.successes===3) b.disabled=false
    if(spec.algorithm==='weighted' && !b.disabled) {
      if(s.errors5xx>=2 || s.latencyMs>900) b.weight=Math.max(1,b.weight-1)
      else if(s.successes===3 && s.latencyMs<200) b.weight=Math.min(100,b.weight+1)
    }
  }
  ensure(next.upstreams.some(b=>!b.disabled && !b.backup && obs.samples.some(s=>s.id===b.id && s.successes===3)),'没有稳定健康的主节点，拒绝调整')
  ensure(JSON.stringify(next)!==JSON.stringify(spec),'未达到连续摘除、回流或调权条件')
  return next
}
