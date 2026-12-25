import { lbRequest, type LbAction } from '../../../services/load-balancer.service'
import { assertInScope } from '../../scope'
import { findDeniedWriteTools } from '../../governance.model'
import { PreApprovalBlockedError } from '../../../services/change-preview.model'
import type { OpsToolContext } from './context'
import type { McpToolDefinition } from '../server'
import { CONNECTION_ID, requiredString } from './helpers'

const string={type:'string'},bool={type:'boolean'}
const integer=(minimum:number,maximum:number)=>({type:'integer',minimum,maximum})
const port=integer(1,65535)
const binding={planId:string,planHash:string},record={runId:string}
const plan={
  sourceRunId:string,name:string,kind:{type:'string',enum:['nginx','haproxy','k8s']},
  port,protocol:{type:'string',enum:['tcp','http','https']},tlsRef:string,path:string,
  algorithm:{type:'string',enum:['round_robin','weighted','least_connections','ip_hash']},cookie:bool,
  backends:{type:'array',minItems:2,maxItems:16,items:{type:'object',additionalProperties:false,
    required:['connectionId','port'],properties:{connectionId:CONNECTION_ID,port,weight:integer(1,100),backup:bool}}},
  serviceType:{type:'string',enum:['ClusterIP','NodePort','LoadBalancer']},targetPort:port,ingressClass:string,hostname:string,
  min:integer(2,49),max:integer(3,50),cpu:integer(30,90),cpuRequestMilli:integer(10,4000)
}
const actions:[LbAction,string,Record<string,unknown>][]=[
  ['plan','只读预览。新建指定 kind、name、protocol、port，可选健康 path，https 要求 tlsRef 名称。代理指定已授权 SSH backends，weighted 可设权重。k8s 用现有 Deployment 名称和 Service 端口，指定 targetPort、min、max、cpu，缺 CPU request 时需明确 cpuRequestMilli，可选 ingressClass 和 hostname。调优只传 connectionId、sourceRunId 重新采样。',plan],
  ['precheck','只读复核计划的真实健康、配置语法或集群服务端预检。',binding],
  ['apply','审批新建入口，验证失败时按计划恢复。',binding],
  ['status','只读查询原运行记录及证据，非实时健康。',record],
  ['verify','实时复核受管配置、监听与后端或集群就绪和扩缩状态。',record],
  ['adjust','审批并执行按原记录实测生成的调优计划。',binding],
  ['rollback','用户明确要求时单独审批恢复原运行，拒绝覆盖漂移配置。',record]
]
export function createLbTools({options,guarded,guardedWrite}:OpsToolContext):McpToolDefinition[] {
  return actions.map(([action,description,fields])=>{
    const name='ops_lb_'+action
    const write=['apply','adjust','rollback'].includes(action)
    const properties={connectionId:CONNECTION_ID,...fields}
    const required=action==='plan'?['connectionId']:Object.keys(properties)
    const handler=async(args:Record<string,unknown>,mark?:(value:'allowed'|'denied')=>void)=>{
      if(Object.keys(args).some(k=>!Object.hasOwn(properties,k)) || required.some(k=>!Object.hasOwn(args,k))) throw Error('负载均衡参数无效')
      const connectionId=requiredString(args,'connectionId')
      const signal=options.taskSignal?.()
      if(!signal) throw Error('请在授权 SSH 任务内使用')
      const {connectionId:_,...input}=args
      return lbRequest(action,connectionId,input,{
        signal,
        revision(id) {
          signal.throwIfAborted()
          assertInScope(options.scope(),id)
          const revision=options.scopeRevision?.(id),policy=options.getPolicy?.()
          if(!revision || signal!==options.taskSignal?.() || (write && (options.taskWriteBlock?.() ||
            findDeniedWriteTools(policy, name, args).length > 0))) {
            throw new PreApprovalBlockedError('policy_denied', '请核对连接授权、写策略与自动恢复权限')
          }
          return revision
        },
        async approve(detail,deploymentEnv,deploymentApprovalId) {
          if(!write) return false
          const allowed=await options.requestApproval({connectionId,kind:'execute',highRisk:true,title:'负载均衡 · '+name,
            detail,deploymentEnv,deploymentApprovalId})
          mark?.(allowed?'allowed':'denied')
          return allowed
        }
      })
    }
    return {name,description,...(write && {write:true}),inputSchema:{type:'object',properties,required,additionalProperties:false},
      handler:write?guardedWrite(name,handler):guarded(name,handler)}
  })
}
