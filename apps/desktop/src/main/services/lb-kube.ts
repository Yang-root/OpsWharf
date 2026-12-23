import { setTimeout as wait } from 'node:timers/promises'
import type { KubectlRunner } from '../connectors/kubectl-runner'
import { digest } from './kube-workload'
import { ensure } from './infra.model'
import type { LoadBalancerSpec } from './load-balancer.model'

// Only generated additions are persisted. No environment values, image pull credentials or Pod manifests.
type Json = Record<string,any>
type Operation = {op:'add'|'remove'|'test';path:string;value?:unknown}
type Resource = {kind:string; manifest:Json}
type Owned = {kind:string; uid:string; hash:string}
export type KubePreview = {cluster:string; uid:string; hash:string; replicas:number; changes:Operation[]; resources:Resource[]}
export type KubeUndo = {owned:Owned[]; patched?:string; uncertain?:boolean}

async function get(run:KubectlRunner,kind:string,name:string):Promise<Json|undefined> {
  const raw=await run(['get',kind,name,'--ignore-not-found=true','-o','json'])
  return raw.trim()?JSON.parse(raw):undefined
}
async function list(run:KubectlRunner,...args:string[]):Promise<Json[]> {
  return JSON.parse(await run(['get',...args,'-o','json'])).items
}
function deployHash(d:Json) {
  const {replicas:_,...stable}=d.spec
  return digest(stable)
}
function patch(run:KubectlRunner,d:Json,ops:Operation[],dry:boolean) {
  const test={op:'test',path:'/metadata/resourceVersion',value:d.metadata.resourceVersion}
  return run(['patch','deployment',d.metadata.name,'--type=json','-p',JSON.stringify([test,...ops]),
    ...(dry?['--dry-run=server']:[]),'-o','json'])
}
function create(run:KubectlRunner,r:Resource,dry:boolean) {
  return run(['create','--field-manager=opswharf',...(dry?['--dry-run=server']:[]),'-f','-','-o','json'],16000,JSON.stringify(r.manifest))
}
function manifests(spec:LoadBalancerSpec):Resource[] {
  const {id,name,options,scaling}=spec
  const listener=spec.target.listeners[0]
  const metadata={name:id,namespace:spec.target.namespace,labels:{'app.kubernetes.io/managed-by':'opswharf'}}
  const selector={app:name}
  const rows:Resource[]=[]
  const add=(kind:string,apiVersion:string,resource:string,body:Json)=>
    rows.push({kind,manifest:{apiVersion,kind:resource,metadata,spec:body}})
  add('pdb','policy/v1','PodDisruptionBudget',{minAvailable:1,selector:{matchLabels:selector}})
  add('service','v1','Service',{type:options.serviceType,selector,ports:[{port:listener.port,targetPort:options.targetPort,protocol:'TCP'}]})
  add('hpa','autoscaling/v2','HorizontalPodAutoscaler',{
    scaleTargetRef:{apiVersion:'apps/v1',kind:'Deployment',name},minReplicas:scaling!.min,maxReplicas:scaling!.max,
    behavior:{scaleUp:{stabilizationWindowSeconds:60},scaleDown:{stabilizationWindowSeconds:300}},
    metrics:[{type:'Resource',resource:{name:'cpu',target:{type:'Utilization',averageUtilization:scaling!.targetValue}}}]})
  if(options.ingressClass) add('ingress','networking.k8s.io/v1','Ingress',{
    ingressClassName:options.ingressClass,
    ...(listener.tlsRef && {tls:[{hosts:[options.hostname],secretName:listener.tlsRef}]}),
    rules:[{host:options.hostname,http:{paths:[{path:'/',pathType:'Prefix',backend:{service:{name:id,port:{number:listener.port}}}}]}}]})
  return rows
}
function workloadChanges(spec:LoadBalancerSpec,d:Json) {
  const pod=d.spec.template.spec
  const container=pod.containers[0]
  const port=spec.options.targetPort
  ensure(d.spec.selector?.matchLabels?.app===spec.name && Object.keys(d.spec.selector.matchLabels).length===1 &&
    !d.spec.selector.matchExpressions?.length && d.spec.template.metadata.labels.app===spec.name &&
    pod.containers.length===1 && container.ports?.some((p:Json)=>p.containerPort===port && (p.protocol??'TCP')==='TCP') &&
    d.spec.replicas>=1 && d.spec.replicas<=spec.scaling!.max &&
    !d.spec.paused && d.spec.strategy?.type!=='Recreate','要求运行中滚动 Deployment、唯一 app 选择器、单容器 TCP 端口，副本不能超过上限')
  const changes:Operation[]=[]
  const add=(path:string,value:unknown)=>changes.push({op:'add',path:'/spec/template/spec/'+path,value})
  if(!container.resources?.requests?.cpu) {
    ensure(spec.options.cpuRequestMilli,'工作负载缺少 CPU request，请明确指定 cpuRequestMilli')
    const cpu=spec.options.cpuRequestMilli+'m'
    if(!container.resources) add('containers/0/resources',{requests:{cpu}})
    else if(!container.resources.requests) add('containers/0/resources/requests',{cpu})
    else add('containers/0/resources/requests/cpu',cpu)
  } else ensure(spec.options.cpuRequestMilli===undefined,'已有 CPU request，禁止覆盖')
  const h=spec.healthCheck
  for(const key of ['readinessProbe','livenessProbe','startupProbe']) {
    if(!container[key]) add('containers/0/'+key,{
      ...(h.type==='tcp'?{tcpSocket:{port}}:{httpGet:{port,path:h.path}}),
      periodSeconds:5,timeoutSeconds:2,failureThreshold:key==='startupProbe'?30:3})
  }
  const term={topologyKey:'kubernetes.io/hostname',labelSelector:{matchLabels:{app:spec.name}}}
  if(!pod.topologySpreadConstraints) add('topologySpreadConstraints',[{...term,maxSkew:1,whenUnsatisfiable:'ScheduleAnyway'}])
  const podAntiAffinity={preferredDuringSchedulingIgnoredDuringExecution:[{weight:100,podAffinityTerm:term}]}
  if(!pod.affinity) add('affinity',{podAntiAffinity})
  else if(!pod.affinity.podAntiAffinity) add('affinity/podAntiAffinity',podAntiAffinity)
  if(d.spec.replicas<spec.scaling!.min) changes.push({op:'add',path:'/spec/replicas',value:spec.scaling!.min})
  return changes
}
async function selectedPods(run:KubectlRunner,spec:LoadBalancerSpec,uid:string) {
  const sets=await list(run,'replicasets','-l','app='+spec.name)
  const authorized=new Set(sets.filter(rs=>rs.metadata.ownerReferences?.some((o:Json)=>
    o.controller===true && o.kind==='Deployment' && o.uid===uid)).map(rs=>rs.metadata.uid))
  const pods=await list(run,'pods','-l','app='+spec.name)
  ensure(pods.length && pods.every(p=>p.metadata.ownerReferences?.some((o:Json)=>
    o.controller===true && o.kind==='ReplicaSet' && o.uid && authorized.has(o.uid))),
    'app 选择器未唯一指向目标 Deployment，请核对副本归属')
  return pods
}
export async function previewKube(run:KubectlRunner,spec:LoadBalancerSpec,cluster:string) {
  const d=await get(run,'deployment',spec.name)
  ensure(d && d.metadata.uid && d.metadata.resourceVersion && d.status?.readyReplicas>=1,'找不到已有就绪副本的 Deployment')
  const changes=workloadChanges(spec,d)
  const {ingressClass,hostname}=spec.options
  if(ingressClass) {
    ensure((await get(run,'ingressclass',ingressClass))?.spec.controller,'未找到指定的 IngressClass')
    const all=JSON.parse(await run(['get','ingresses','-o','json','--chunk-size=100'])).items as Json[]
    ensure(!all.some(i=>i.spec.rules?.some((r:Json)=>r.host===hostname)),'域名已有入口规则')
  }
  ensure(!(await list(run,'hpa')).some(x=>x.spec.scaleTargetRef.kind==='Deployment' && x.spec.scaleTargetRef.name===spec.name),
    '已有 HPA 控制该工作负载')
  const cpu=await run(['top','pods','-l','app='+spec.name,'--no-headers'])
  ensure(cpu.trim().split('\n').some(row=>/^\S+\s+\d+m?\s+/.test(row)),'未发现 CPU 指标，请检查 metrics-server')
  const resources=manifests(spec)
  const types:Record<string,string>={service:'services',pdb:'poddisruptionbudgets',ingress:'ingresses',hpa:'horizontalpodautoscalers'}
  for(const r of resources) {
    ensure(!await get(run,r.kind,spec.id),'同名集群资源已存在，拒绝覆盖')
    const canDelete=await run(['auth','can-i','delete',types[r.kind]+'/'+spec.id])
    ensure(canDelete.trim()==='yes','缺少恢复所需的删除权限')
    await create(run,r,true)
  }
  if(changes.length) await patch(run,d,changes,true)
  const pods=await selectedPods(run,spec,d.metadata.uid)
  const topology=pods.map(p=>({name:p.metadata.name,address:p.status?.podIP,node:p.spec.nodeName,
    ready:p.status?.conditions?.some((c:Json)=>c.type==='Ready' && c.status==='True')}))
  const preview:KubePreview={cluster,uid:d.metadata.uid,hash:deployHash(d),replicas:d.spec.replicas,changes,resources}
  return {preview,topology}
}

export async function installKube(run:KubectlRunner,spec:LoadBalancerSpec,p:KubePreview,undo:KubeUndo,check:()=>void,save:()=>Promise<void>) {
  const d=await get(run,'deployment',spec.name)
  ensure(d?.metadata.uid===p.uid && d && deployHash(d)===p.hash && d.spec.replicas===p.replicas,'工作负载已漂移')
  for(const r of p.resources) {
    check()
    undo.uncertain=true
    const value=JSON.parse(await create(run,r,false))
    ensure(value.metadata.uid && value.metadata.name===spec.id,'创建结果未知')
    undo.owned.push({kind:r.kind,uid:value.metadata.uid,hash:digest(value.spec)})
    undo.uncertain=false
    await save()
    if(r.kind==='pdb' && p.changes.length) {
      check()
      undo.uncertain=true
      const result=JSON.parse(await patch(run,d,p.changes,false))
      undo.patched=deployHash(result)
      undo.uncertain=false
      await save()
    }
  }
  check()
  await rollout(run,spec)
}
function rollout(run:KubectlRunner,spec:LoadBalancerSpec) {
  return run(['rollout','status','deployment/'+spec.name,'--timeout=90s'],100000)
}
async function owned(run:KubectlRunner,id:string,r:Owned) {
  const obj=await get(run,r.kind,id)
  ensure(obj && obj.metadata.uid===r.uid && digest(obj.spec)===r.hash &&
    obj.metadata.labels?.['app.kubernetes.io/managed-by']==='opswharf','受管资源已变化，需人工核对')
  return obj
}
async function deployment(run:KubectlRunner,spec:LoadBalancerSpec,p:KubePreview,u:KubeUndo) {
  const d=await get(run,'deployment',spec.name)
  ensure(d && d.metadata.uid===p.uid && deployHash(d)===(u.patched??p.hash),'Deployment 已漂移')
  return d
}
export async function verifyKube(run:KubectlRunner,spec:LoadBalancerSpec,p:KubePreview,u:KubeUndo,signal:AbortSignal,retry=false) {
  for(let i=0;;i++) {
    if(i) await wait(3000,undefined,{signal})
    const d=await deployment(run,spec,p,u)
    const resources=new Map<string,Json>()
    for(const r of u.owned) resources.set(r.kind,await owned(run,spec.id,r))
    const slices=await list(run,'endpointslices','-l','kubernetes.io/service-name='+spec.id)
    const ready=new Set(slices.flatMap(s=>s.endpoints??[]).filter(e=>e.conditions?.ready===true && !e.conditions?.terminating)
      .map(e=>e.targetRef?.uid))
    const pods=await selectedPods(run,spec,p.uid)
    const current=pods.filter(v=>!v.metadata.deletionTimestamp && v.status?.conditions?.some((c:Json)=>c.type==='Ready' && c.status==='True'))
    const replicas=d.spec.replicas
    const hpa=resources.get('hpa')?.status
    const cpu=hpa?.currentMetrics?.find((m:Json)=>m.resource?.name==='cpu')?.resource?.current?.averageUtilization
    const endpoint=(k:string)=>resources.get(k)?.status?.loadBalancer?.ingress?.length>0
    const ok=resources.size===p.resources.length && typeof cpu==='number' && hpa.conditions?.some((c:Json)=>c.type==='ScalingActive' && c.status==='True')===true &&
      replicas>=spec.scaling!.min && replicas<=spec.scaling!.max &&
      d.status.readyReplicas===replicas && current.length===replicas && ready.size===replicas && current.every(v=>v.metadata.uid && ready.has(v.metadata.uid)) &&
      resources.get('pdb')?.status?.currentHealthy>=1 && (!spec.options.ingressClass || endpoint('ingress')) &&
      (spec.options.serviceType!=='LoadBalancer' || endpoint('service'))
    if(ok || !retry || i>=15) return {ok:Boolean(ok),replicas,cpu,readyEndpoints:ready.size,at:Date.now(),
      pods:pods.map(v=>({name:v.metadata.name,node:v.spec.nodeName,receiving:ready.has(v.metadata.uid)}))}
  }
}
export async function restoreKube(run:KubectlRunner,spec:LoadBalancerSpec,p:KubePreview,u:KubeUndo,dry=false) {
  const d=await deployment(run,spec,p,u)
  for(const r of u.owned) await owned(run,spec.id,r)
  const inverse:Operation[]=u.patched?p.changes.filter(x=>x.path!=='/spec/replicas').map(x=>({op:'remove',path:x.path})):[]
  if(u.patched || u.owned.some(r=>r.kind==='hpa')) inverse.push({op:'add',path:'/spec/replicas',value:p.replicas})
  if(inverse.length) await patch(run,d,inverse,true)
  if(dry) return
  for(const r of [...u.owned].reverse()) {
    await owned(run,spec.id,r)
    await run(['delete',r.kind,spec.id,'--wait=true','--timeout=10s'])
    ensure(!await get(run,r.kind,spec.id),'受管资源未移除')
  }
  if(inverse.length) {
    await patch(run,await deployment(run,spec,p,u),inverse,false)
    await rollout(run,spec)
  }
  const old=await get(run,'deployment',spec.name)
  ensure(!u.uncertain && old && old.metadata.uid===p.uid && deployHash(old)===p.hash &&
    old.spec.replicas===p.replicas && old.status.readyReplicas===p.replicas,'恢复结果待人工确认')
}
