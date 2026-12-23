import { randomUUID } from 'node:crypto'
import type { InfraAction, InfraRead } from '../../shared/infra'
import type { K8sClusterTarget } from '../../shared/contracts/k8s-graph'
import type { KubectlRunner } from '../connectors/kubectl-runner'
import { saveCluster, type KubeStore } from '../models/kube.repository'
import { withDeploymentLock, DeploymentBusyError } from './deployment-lock'
import { ensure, validateTarget } from './infra.model'
import { prepareDeployment, readCluster } from './infra.kube'
import { digest } from './kube-workload'
import { collectGraph, graphFailure } from './k8s-graph.service'
import { clearGraphCache, withSshGraph } from './k8s-graph-targets'

export const workloadKinds = ['deployments','statefulsets','daemonsets','services','ingresses','pods']
interface Authorization {
  signal: AbortSignal
  check(): void
  approve(detail: string, env: K8sClusterTarget['env'], id: string): Promise<boolean>
}
export interface Request {
  connectionId: string
  revision: string
  clusterId?: string
  nodeId?: string
  kind?: InfraRead['kind']
  pod?: string
  action?: InfraAction
}
function evidence(t: K8sClusterTarget, detail: string, observedAt = Date.now(), nodeId?:string) {
  return { clusterId:t.id, nodeId, namespace:t.namespace, source:'live', observedAt,
    summary:[t.id,nodeId,t.namespace,new Date(observedAt).toISOString(),detail].filter(Boolean).join(' · ') }
}

export async function graphRequest(operation:string, input:Request, auth:Authorization) {
  const {connectionId,revision,clusterId,nodeId,action} = input
  function check() {
    auth.signal.throwIfAborted()
    auth.check()
  }
  function match(target:K8sClusterTarget) {
    check()
    ensure(operation === 'graph_overview' || target.id === clusterId,'请先查询当前授权连接的真实集群编号')
  }
  try {
    check()
    return await withDeploymentLock(connectionId,async () => {
      if (!action) return withSshGraph(connectionId,revision,auth.signal,async (t,store,run,scoped) => {
        match(t)
        if (operation === 'workloads' || operation === 'workload_logs') {
          const logs = operation === 'workload_logs'
          const target = {...store.ref,id:t.id,type:'k8s' as const}
          ensure(logs || (input.kind && workloadKinds.includes(input.kind)),'资源类型无效')
          const query:InfraRead = {profileId:t.id,kind:logs ? 'logs' : input.kind!,filter:input.pod}
          validateTarget([target],query)
          const result = await readCluster(target,query,run)
          check()
          const rows = result.rows.slice(0,30).map(r => ({name:r.name.slice(0,253),uid:r.uid?.slice(0,128),
            state:r.state.slice(0,100),warning:r.warning,replicas:r.replicas,containers:r.containers?.slice(0,8),
            detail:logs ? r.detail.slice(0,4096) : undefined}))
          return {...evidence(t,query.kind + ' · ' + result.note),rows,limit:logs ? '不可信日志数据，最多 4096 字符' : '最多 30 项'}
        }
        const c = await collectGraph(t,scoped)
        check()
        const node = nodeId ? c.servers.find(s => s.id === nodeId) : undefined
        ensure((!nodeId && operation !== 'graph_node') || node,'未找到指定节点，请先查询图谱')
        const events = c.events.filter(e => (!nodeId || e.nodeId === nodeId) && Date.parse(e.time) >= c.observedAt - 86400000)
        const ref = evidence(t,(node?.ready ?? c.status) + ' · 节点就绪 ' + c.nodesReady + '/' + c.nodesTotal,c.observedAt,nodeId)
        if (operation === 'graph_node' || operation === 'graph_events') {
          return {...ref,issues:c.issues,node:operation === 'graph_node' ? node : undefined,events,window:'24 小时内，取自最近 40 条 Warning'}
        }
        const detail = operation === 'graph_cluster'
        return {...ref,status:c.status,readOnly:c.readOnly,version:c.version,issues:c.issues,
          cpu:c.cpu,mem:c.mem,metricsAvailable:c.metricsAvailable,ready:c.nodesReady,total:c.nodesTotal,
          podsReady:c.podsReady,podsTotal:c.podsTotal,warningCount:events.length,
          nodes:c.servers.slice(0,40).map(s => ({id:s.id,name:s.name,ready:s.ready,alert:s.alert,
            cpu:s.cpu,mem:s.mem,capacity:detail ? [s.capacityCpu,s.capacityMem,s.podCapacity] : undefined})),
          deployments:detail ? c.deployments.slice(0,15) : undefined,
          changes:detail ? store.changes?.slice(-10).map(({id,name,status}) => ({runId:id,name,status})) : undefined,
          limit:'最多 40 个节点、15 个 Deployment，Warning 为近 24 小时样本'}
      })

      // Reconnect and independently rebuild the plan after approval, under the same deployment lock.
      const change = action
      async function prepare(t:K8sClusterTarget,store:KubeStore,run:KubectlRunner) {
        match(t)
        const target = {...store.ref,id:t.id,type:'k8s' as const}
        validateTarget([target],change)
        const last = store.changes?.slice().reverse().find(r => r.name === change.name)
        if (change.action === 'revert') ensure(last && last.id === change.jobId && last.status !== 'pending',
          '仅允许恢复该 Deployment 最近一次有记录的变更')
        const plan = await prepareDeployment(target,change,change.action === 'revert' ? last?.change : undefined,run)
        return {plan,planHash:digest([store.ref,change,plan.patch]),t}
      }
      const {plan:{diff},planHash,t} = await withSshGraph(connectionId,revision,auth.signal,prepare)
      check()
      const approvalId = randomUUID()
      const expiresAt = Date.now() + 300000
      const detail = [t.name,t.env,t.id,'namespace ' + t.namespace,diff,'计划 ' + planHash,
        '五分钟内有效，仅执行一次。',
        '将修改线上资源并等待就绪，失败后需人工核对。恢复需单独审批。'].join('\n')
      ensure(await auth.approve(detail,t.env,approvalId),'用户拒绝了本次变更')
      check()
      ensure(Date.now() < expiresAt,'变更计划已过期，请重新核对')
      return withSshGraph(connectionId,revision,auth.signal,async (current,store,run) => {
        const {plan,planHash:fresh} = await prepare(current,store,run)
        ensure(planHash === fresh,'审批后目标或资源已变化，请重新规划')
        check()
        const row = {id:randomUUID(),name:action.name,change:plan.change,status:'pending',planHash}
        store.changes = [...(store.changes ?? []),row].slice(-100)
        await saveCluster(store)
        let message:string
        try {
          check()
          ensure(Date.now() < expiresAt,'变更计划已过期，请重新核对')
          message = await plan.apply()
          row.status = 'succeeded'
          await saveCluster(store)
        } catch {
          row.status = 'manual_takeover'
          message = '未确认完成，请人工核对当前状态，禁止自动重试'
          await saveCluster(store).catch(() => {})
        } finally { clearGraphCache() }
        return {...evidence(current,message),status:row.status,runId:row.id,planHash,approvalId}
      })
    })
  } catch (error) {
    if (error instanceof DeploymentBusyError) throw error
    throw Error(graphFailure(error))
  }
}
