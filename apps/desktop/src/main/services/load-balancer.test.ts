import { beforeEach, describe, expect, it, vi } from 'vitest'
import { assertKubectl, type KubectlRunner } from '../connectors/kubectl-runner'
import { createOpsTools } from '../ai/mcp/tools'
import { makeSpec, tune, type Binding } from './load-balancer.model'
import { renderProxy, proxyRequest } from './lb-proxy'
import { installKube, previewKube, restoreKube, verifyKube, type KubeUndo } from './lb-kube'
import type { LbRun } from '../models/lb.repository'

vi.mock('electron',()=>new Proxy({app:{getPath:()=>process.env.TEMP??'.'}},{get:(t,k)=>Reflect.get(t,k)??{}}))
vi.mock('./lb-proxy',async original=>({...await original<typeof import('./lb-proxy')>(),proxyRequest:vi.fn()}))
vi.mock('../models/connection.repository',async original=>({...await original<typeof import('../models/connection.repository')>(),
  readConnections:async()=>hosts.map(c=>({...c,updatedAt:c.revision,type:'ssh'}))}))
const records=new Map<string,LbRun>()
vi.mock('../models/lb.repository',()=>({
  saveLb:async(r:LbRun)=>records.set(r.runId,structuredClone(r)),
  readLb:async(id:string)=>structuredClone(records.get(id))
}))
const hosts:Binding[]=['edge','a','b'].map((id,i)=>({id,host:'10.0.0.'+(i+1),env:'prod',revision:'1'}))
const proxy={kind:'haproxy',name:'web',port:8443,protocol:'https',tlsRef:'web',path:'/health',
  algorithm:'weighted',backends:[{connectionId:'a',port:8080,weight:100},{connectionId:'b',port:8080,weight:3}]}
const kubernetes={kind:'k8s',name:'web',protocol:'https',tlsRef:'secret',port:80,targetPort:8080,cpuRequestMilli:100,
  ingressClass:'nginx',hostname:'www.test.example',min:2,max:5,cpu:65}
function observation(a:number,b:number) {
  return {start:Date.now()-5000,end:Date.now(),samples:[a,b].map((successes,i)=>({
    id:hosts[i+1].id+':8080',successes,failures:3-successes,latencyMs:50,errors5xx:0}))}
}
describe('负载均衡配置和真实采样约束',()=>{
  it('生成 TLS、会话、备份、权重、L4 透传和故障阈值',()=>{
    const s=makeSpec({...proxy,cookie:true},hosts)
    s.upstreams[1].backup=true
    const ha=renderProxy(s)
    for(const part of ['cookie OPSLB','weight 100',' backup','ssl crt /etc/haproxy/tls/web.pem','GET /health','rise 3 fall 3']) expect(ha).toContain(part)
    const nginx=renderProxy(makeSpec({...proxy,kind:'nginx'},hosts))
    expect(nginx).toContain('max_fails=3 fail_timeout=10s')
    expect(nginx).toContain('/etc/nginx/tls/web.key')
    const tcp=renderProxy(makeSpec({...proxy,kind:'nginx',protocol:'tcp',tlsRef:undefined,path:undefined},hosts))
    expect(tcp).toContain('proxy_pass opslb_web;')
    expect(tcp).not.toContain('http://')
  })
  it.each([{port:0},{name:'a;\n'},{tlsRef:'../key'},{path:'/x;'}, {kind:'nginx',cookie:true},
    {backends:[proxy.backends[0],{...proxy.backends[1],weight:101}]},{algorithm:'ip_hash'}, {command:'bad'}])('拒绝越界或注入 %j',patch=>{
    expect(()=>makeSpec({...proxy,...patch},hosts)).toThrow()
  })
  it('禁止跨环境、回环和重复端口',()=>{
    expect(()=>makeSpec(proxy,[hosts[0],{...hosts[1],env:'test'},hosts[2]])).toThrow(/环境/)
    for(const address of ['127.0.0.1',hosts[1].host,'169.254.169.254'])
      expect(()=>makeSpec(proxy,[hosts[0],hosts[1],{...hosts[2],host:address}])).toThrow()
  })
  it('连续失败摘除，连续成功回流，冷却、权重上限和最少健康主节点生效',()=>{
    const s=makeSpec(proxy,hosts)
    const down=tune(s,observation(3,0),0)
    expect(down.upstreams[1].disabled).toBe(true)
    expect(renderProxy(down)).toContain('fall 3 disabled')
    expect(down.upstreams[0].weight).toBe(100)
    expect(()=>tune(down,observation(3,2),0)).toThrow(/条件/)
    expect(()=>tune(down,observation(3,3),Date.now())).toThrow(/60/)
    expect(tune(down,observation(3,3),0).upstreams[1].disabled).toBe(false)
    expect(()=>tune(s,observation(0,0),0)).toThrow(/主节点/)
    const m=observation(3,1)
    m.samples[1].errors5xx=2
    expect(tune(s,m,0).upstreams[1].weight).toBe(2)
    expect(()=>tune(s,{...m,start:Date.now()},0)).toThrow(/窗口/)
  })
})

const remote=vi.mocked(proxyRequest)
const before='a'.repeat(64),after='b'.repeat(64)
beforeEach(()=>{
  records.clear()
  remote.mockReset().mockImplementation(async(_host,_spec,_signal,action,_id,_old,_new,previous)=>({
    status:['apply','verify','rollback'].includes(action)?'succeeded':'ready',ok:true,
    before:previous?after:before,after:previous?'c'.repeat(64):after,expiresSoon:false,
    observation:observation(3,previous || action==='sample'?0:3)
  }))
})
function session() {
  const scope=new Set(hosts.map(c=>c.id))
  const controller=new AbortController()
  const audit=vi.fn(),approve=vi.fn(async(_request:unknown)=>true)
  const denied:string[]=[]
  const tools=createOpsTools({audit,scope:()=>scope,taskSignal:()=>controller.signal,scopeRevision:()=>'1',requestApproval:approve,
    getPolicy:()=>({deniedWriteTools:denied,requireProdConfirm:true,subagentEnabled:false})})
  const call=async(action:string,input:Record<string,unknown>)=>tools.find(t=>t.name==='ops_lb_'+action)!
    .handler({connectionId:'edge',...input}) as Promise<any>
  const plan=async(input:Record<string,unknown>=proxy)=>{
    const {planId,planHash}=await call('plan',input)
    return {planId,planHash}
  }
  return {scope,controller,audit,approve,denied,call,plan}
}
describe('Agent 工具读写、授权与回执',()=>{
  it('预检、单次审批、验证、独立恢复审批及审计最小化',async()=>{
    const {call,plan,approve,audit}=session()
    const id=await plan()
    await call('precheck',id)
    expect(approve).not.toHaveBeenCalled()
    await expect(call('apply',{...id,planHash:'wrong'})).rejects.toThrow()
    const result=await call('apply',id)
    expect(result.verified).toBe(true)
    await expect(call('apply',id)).rejects.toThrow(/过期/)
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({deploymentEnv:'prod',highRisk:true,detail:expect.stringContaining('10.0.0.2')}))
    const run={runId:result.runId}
    expect((await call('verify',run)).ok).toBe(true)
    expect((await call('rollback',run)).verified).toBe(true)
    expect((await call('status',run)).status).toBe('rolled_back')
    expect(approve).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(audit.mock.calls)).not.toContain('10.0.0.')
  })
  it('调优绑定原配置、独立审批和历史记录',async()=>{
    const {plan,call}=session()
    const {runId}=await call('apply',await plan())
    records.get(runId)!.at-=61000
    const id=await plan({sourceRunId:runId})
    const change=await call('adjust',id)
    expect(change.verified).toBe(true)
    expect(records.get(runId)?.status).toBe('superseded')
    await expect(call('rollback',{runId})).rejects.toThrow()
    await call('rollback',{runId:change.runId})
    expect(records.get(runId)?.status).toBe('succeeded')
  })
  it('后端越权时不采样',async()=>{
    const {scope,plan}=session()
    scope.delete('a')
    await expect(plan()).rejects.toThrow(/授权/)
    expect(remote).not.toHaveBeenCalled()
  })
  it.each(['scope','policy','denied','abort','drift'])('审批中发生 %s 时禁止落盘',async reason=>{
    const {scope,controller,approve,plan,call,denied}=session()
    const id=await plan()
    approve.mockImplementationOnce(async()=>{
      if(reason==='scope') scope.delete('b')
      if(reason==='policy') denied.push('ops_lb_rollback')
      if(reason==='abort') controller.abort()
      if(reason==='drift') remote.mockResolvedValueOnce({before:after,after,ok:true,status:'ready',observation:observation(3,3),expiresSoon:false})
      return reason!=='denied'
    })
    await expect(call('apply',id)).rejects.toThrow()
    expect(remote.mock.calls.some(args=>args[3]==='apply')).toBe(false)
    expect(records.size).toBe(0)
  })
  it('自动恢复仍按执行失败记账',async()=>{
    const {plan,call,audit}=session()
    const run=remote.getMockImplementation()!
    remote.mockImplementation(async(...args)=>({...await run(...args),...(args[3]==='apply'?{ok:false,status:'rolled_back' as const}:{})}))
    expect(await call('apply',await plan())).toMatchObject({status:'rolled_back',ok:false,verified:false})
    expect(audit.mock.calls.at(-1)?.[0].status).toBe('error')
  })
})
function fakeCluster() {
  const objects:Record<string,any>={
    ingressclass:{spec:{controller:'nginx'}},
    deployment:{metadata:{uid:'web',name:'web',resourceVersion:'1'},status:{readyReplicas:1},
      spec:{replicas:1,selector:{matchLabels:{app:'web'}},template:{metadata:{labels:{app:'web'}},
        spec:{containers:[{ports:[{containerPort:8080}],resources:{}}]}}}}
  }
  const calls:string[]=[]
  const pods=['p1','p2'].map(uid=>({metadata:{uid,name:uid,ownerReferences:[{kind:'ReplicaSet',uid:'rs',controller:true}]},status:{conditions:[{type:'Ready',status:'True'}]},spec:{nodeName:'node'}}))
  const endpoints=pods.map(p=>({targetRef:{uid:p.metadata.uid},conditions:{ready:true}}))
  const run:KubectlRunner=async(args,_timeout,stdin)=>{
    const [op,kind]=args
    assertKubectl(['--context=dev','--namespace=test','--server=https://test','--request-timeout='+(op==='rollout'?'95s':'12s'),...args],stdin)
    calls.push(args.join(' '))
    if(op==='top') return 'web-abc 90m 120Mi'
    if(op==='auth') return 'yes'
    if(op==='get') {
      if(kind==='replicasets') return JSON.stringify({items:[{metadata:{uid:'rs',ownerReferences:[{kind:'Deployment',controller:true,uid:'web'}]}}]})
      if(kind==='pods') return JSON.stringify({items:pods})
      if(kind==='endpointslices') return JSON.stringify({items:[{endpoints}]})
      if(kind==='ingresses' || kind==='hpa' && args[2]==='-o') return '{"items":[]}'
      return objects[kind]?JSON.stringify(objects[kind]):''
    }
    if(args.includes('--dry-run=server')) return '{}'
    if(op==='create') {
      const obj=JSON.parse(stdin!)
      const key=({HorizontalPodAutoscaler:'hpa',PodDisruptionBudget:'pdb',Service:'service',Ingress:'ingress'} as Record<string,string>)[obj.kind]
      obj.metadata.uid=key
      obj.status={conditions:[{type:'ScalingActive',status:'True'}],currentHealthy:2,currentMetrics:[{resource:{name:'cpu',current:{averageUtilization:58}}}],loadBalancer:{ingress:[{ip:'10.0.0.1'}]}}
      objects[key]=obj
      return JSON.stringify(obj)
    }
    if(op==='patch') {
      const d=objects.deployment
      for(const operation of JSON.parse(args[5])) {
        const path=operation.path.split('/').slice(1)
        const last=path.pop()
        const parent=path.reduce((o:any,k:string)=>o[k],d)
        if(operation.op==='test') expect(parent[last]).toBe(operation.value)
        else if(operation.op==='remove') delete parent[last]
        else parent[last]=operation.value
      }
      d.status.readyReplicas=d.spec.replicas
      return JSON.stringify(d)
    }
    if(op==='delete') delete objects[kind]
    return ''
  }
  const spec=makeSpec(kubernetes,[hosts[0]])
  spec.target.namespace='test'
  const undo:KubeUndo={owned:[]}
  return {objects,spec,run,calls,undo,endpoints}
}
describe('受管 Kubernetes 资源',()=>{
  it('仅 dry-run 规划，按资源验证就绪、摘除与回滚',async()=>{
    const {objects,spec,run,calls,undo,endpoints}=fakeCluster()
    const {preview,topology}=await previewKube(run,spec,'cluster')
    expect(topology).toHaveLength(2)
    expect(calls.filter(c=>c.includes('--dry-run=server'))).toHaveLength(5)
    expect(objects.service).toBeUndefined()
    await installKube(run,spec,preview,undo,vi.fn(),async()=>{})
    expect(objects.hpa.spec.behavior.scaleDown.stabilizationWindowSeconds).toBe(300)
    expect(objects.ingress.spec.tls[0].secretName).toBe('secret')
    const pod=objects.deployment.spec.template.spec
    expect(pod.containers[0]).toMatchObject({resources:{requests:{cpu:'100m'}},readinessProbe:{httpGet:{port:8080}},startupProbe:{},livenessProbe:{}})
    expect(pod.affinity.podAntiAffinity).toBeDefined()
    expect(pod.topologySpreadConstraints).toHaveLength(1)
    const verify=()=>verifyKube(run,spec,preview,undo,new AbortController().signal)
    expect(await verify()).toMatchObject({ok:true,cpu:58,readyEndpoints:2})
    endpoints[1].conditions.ready=false
    expect((await verify()).ok).toBe(false)
    endpoints[1].conditions.ready=true
    objects.hpa.status.currentMetrics=[]
    expect((await verify()).ok).toBe(false)
    await restoreKube(run,spec,preview,undo)
    expect(objects.service).toBeUndefined()
    expect(objects.deployment.spec.replicas).toBe(1)
    expect(pod.containers[0].resources).toEqual({})
    expect(pod.affinity).toBeUndefined()
  })
  it('中途取消后仅还原已写资源',async()=>{
    const {spec,run,undo,objects}=fakeCluster()
    const {preview}=await previewKube(run,spec,'cluster')
    const check=()=>{if(undo.patched) throw Error('取消')}
    await expect(installKube(run,spec,preview,undo,check,async()=>{})).rejects.toThrow(/取消/)
    expect(undo.owned).toHaveLength(1)
    await restoreKube(run,spec,preview,undo)
    expect(objects.pdb).toBeUndefined()
  })
  it('拒绝覆盖同名或重建的资源',async()=>{
    const {spec,run,undo,objects}=fakeCluster()
    const {preview}=await previewKube(run,spec,'cluster')
    await installKube(run,spec,preview,undo,vi.fn(),async()=>{})
    await expect(previewKube(run,spec,'cluster')).rejects.toThrow()
    objects.service.metadata.uid='other'
    await expect(restoreKube(run,spec,preview,undo)).rejects.toThrow(/变化/)
    expect(objects.ingress).toBeDefined()
  })
  it.each(['top','auth','replicasets'])('指标、权限或归属缺失时禁止发布 %s',async missing=>{
    const {run,spec,objects}=fakeCluster()
    const denied:KubectlRunner=async(args,t,stdin)=>{
      if(args[0]===missing) return missing==='auth'?'no':''
      if(args[1]===missing) return '{"items":[]}'
      return run(args,t,stdin)
    }
    await expect(previewKube(denied,spec,'cluster')).rejects.toThrow(/指标|权限|归属/)
    expect(objects.service).toBeUndefined()
  })
  it('禁止任意删除和扩缩超限',()=>{
    expect(()=>assertKubectl(['--context=x','--namespace=test','--server=https://test','--request-timeout=12s',
      'delete','service','web','--wait=true','--timeout=10s'])).toThrow()
    expect(()=>makeSpec({...kubernetes,max:51},[hosts[0]])).toThrow()
  })
})
