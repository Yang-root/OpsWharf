import template from '../connectors/lb-proxy.py?raw'
import { connectSshClient } from '../connectors/ssh.connector'
import { sshDeploymentExecutor } from '../connectors/deployment-executor'
import { resolveSshTarget } from './ssh.service'
import { ensure } from './infra.model'
import type { Binding, LoadBalancerSpec, Observation } from './load-balancer.model'

export function renderProxy(spec:LoadBalancerSpec) {
  const {kind,id,algorithm,options,healthCheck:h}=spec
  const {port,protocol,tlsRef}=spec.target.listeners[0]
  const tcp=protocol==='tcp'
  const name=id.replaceAll('-','_')
  const lines=['# BEGIN '+id]
  if(kind==='nginx') {
    lines.push('upstream '+name+' {')
    if(algorithm==='least_connections') lines.push('  least_conn;')
    if(algorithm==='ip_hash') lines.push(tcp?'  hash $remote_addr consistent;':'  ip_hash;')
    for(const b of spec.upstreams) {
      lines.push('  server '+b.address+':'+b.port+' weight='+b.weight+' max_fails=3 fail_timeout=10s'+
        (b.backup?' backup':'')+(b.disabled?' down':'')+';')
    }
    lines.push('}','server {','  listen '+port+(tlsRef?' ssl':'')+';')
    if(tlsRef) lines.push('  ssl_certificate /etc/nginx/tls/'+tlsRef+'.crt;','  ssl_certificate_key /etc/nginx/tls/'+tlsRef+'.key;')
    if(tcp) lines.push('  proxy_pass '+name+';')
    else lines.push('  location / {','    proxy_set_header Host $host;','    proxy_pass http://'+name+';','  }')
    lines.push('}')
  } else {
    ensure(kind==='haproxy','不支持的代理')
    const mode=tcp?'tcp':'http'
    lines.push('frontend '+name+'_in','  mode '+mode,'  bind *:'+port+(tlsRef?' ssl crt /etc/haproxy/tls/'+tlsRef+'.pem':''),
      '  timeout client 30s','  default_backend '+name,'backend '+name,'  mode '+mode,
      '  timeout connect 2s','  timeout server 30s','  timeout check '+h.timeoutMs+'ms',
      '  balance '+(algorithm==='least_connections'?'leastconn':algorithm==='ip_hash'?'source':'roundrobin'))
    if(!tcp) lines.push('  option httpchk GET '+h.path,'  http-check expect status 200')
    const cookie=options.sessionStickiness==='cookie'
    if(cookie) lines.push('  cookie OPSLB insert indirect nocache httponly'+(tlsRef?' secure':''))
    spec.upstreams.forEach((b,i)=>lines.push('  server node'+i+' '+b.address+':'+b.port+' weight '+b.weight+
      ' check inter 2s rise 3 fall 3'+(cookie?' cookie n'+i:'')+(b.backup?' backup':'')+(b.disabled?' disabled':'')))
  }
  return [...lines,'# END '+id,''].join('\n')
}

export interface ProxyResult {
  before:string; after:string; observation:Observation; expiresSoon:boolean
  ok:boolean; status:'ready'|'succeeded'|'rolled_back'|'manual_takeover'|'blocked'|'unhealthy'
  listener?:number; error?:string; reloadProbes?:number
}
export async function proxyRequest(host:Binding,spec:LoadBalancerSpec,signal:AbortSignal,
  action:'inspect'|'sample'|'apply'|'verify'|'rollback'|'restoreCheck', runId='', before='', after='', previous?:LoadBalancerSpec) {
  const {target}=await resolveSshTarget(host.id,host.revision)
  signal.throwIfAborted()
  const client=await connectSshClient(target)
  try {
    const result=await sshDeploymentExecutor(client).run('/usr/bin/python3',['-I','-c',template],90000,signal,
      JSON.stringify({action,spec,block:renderProxy(spec),runId,before,after,previous}))
    ensure(result.exitCode===0 && !result.truncated && !result.signal && !result.timedOut && !result.cancelled,'代理执行中断，需核对远端配置和服务')
    const data=JSON.parse(result.stdout) as ProxyResult
    ensure(data && typeof data.ok==='boolean' && ['ready','succeeded','rolled_back','manual_takeover','blocked','unhealthy'].includes(data.status),
      '代理未返回有效回执')
    ensure(data.status!=='blocked',Object.hasOwn(proxyReasons,String(data.error))?proxyReasons[String(data.error)]:'代理预检失败')
    ensure(Object.keys(data).every(k=>['status','before','after','listener','ok','observation','expiresSoon','reloadProbes'].includes(k)) &&
      [data.before,data.after].every(h=>h===undefined || typeof h==='string' && /^[a-f0-9]{64}$/.test(h)) &&
      [data.listener,data.reloadProbes].every(n=>n===undefined || Number.isSafeInteger(n)) &&
      (data.expiresSoon===undefined || typeof data.expiresSoon==='boolean'),'代理回执字段异常')
    const obs=data.observation
    if(obs || ['inspect','sample','verify'].includes(action) || (action==='apply' && data.ok)) {
      ensure(obs && Number.isSafeInteger(obs.start) && Number.isSafeInteger(obs.end) && Array.isArray(obs.samples) &&
        obs.samples.length===spec.upstreams.length && obs.samples.every((s,i)=>s.id===spec.upstreams[i].id &&
          [s.successes,s.failures,s.errors5xx,s.latencyMs].every(n=>Number.isSafeInteger(n) && n>=0) &&
          s.successes+s.failures===3 && s.errors5xx<=s.failures),'代理健康采样无效')
      data.observation={start:obs.start,end:obs.end,samples:obs.samples.map(({id,successes,failures,errors5xx,latencyMs})=>
        ({id,successes,failures,errors5xx,latencyMs}))}
    }
    if(data.ok && (action==='apply' || action==='verify')) {
      ensure(data.status==='succeeded' && data.listener===3 &&
        spec.upstreams.every((b,i)=>b.disabled || obs.samples[i].successes===3),'代理未通过连续健康检查')
    }
    return data
  } finally { client.end() }
}
const proxyReasons:Record<string,string>={
  syntax:'代理语法校验失败，请检查模块、include 路径及配置',
  conflict:'端口冲突、非受管文件或配置已漂移',
  health:'没有稳定健康的主节点或存在未摘除的故障后端',
  tls:'证书不可用或已过期', service:'代理未运行或服务不可重载',
  permission:'请核对 root 权限、配置文件及备份路径'
}
