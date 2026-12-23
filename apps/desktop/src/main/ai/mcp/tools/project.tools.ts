import type { ProjectRequest } from '../../../../shared/contracts/project-release'
import { executeProject,planProject,verifyProject } from '../../../services/project-release.service'
import { approvalText,type ProjectAuth } from '../../../services/project-release.model'
import { assertInScope } from '../../scope'
import { isWriteToolDenied } from '../../governance.model'
import type { OpsToolContext } from './context'
import type { McpToolDefinition } from '../server'
import { CONNECTION_ID, requiredString } from './helpers'

const string={type:'string'}
const specs:[string,string,Record<string,unknown>,string[]?][]=[
  ['plan','按 ops_release_list 的应用 ID 或 ops_k8s_graph_overview 的集群 ID 预检。Compose 传 tag，K8s 传完整镜像及查询得到的 deployment、container 与 uid。生产需已审批工单。只生成计划。',
    {targetId:string,env:{type:'string',enum:['test','local','prod']},version:string,ticketId:string,deployment:string,container:string,uid:string},['targetId','env','version']],
  ['execute','审批并执行原计划，等待健康检查、观察与必要的已授权恢复。',{planId:string,planHash:string}],
  ['verify','按 runId 查询健康检查、观察和恢复证据。成功记录还会只读复验现场，以 recheck 为准，不重放部署。',{runId:string}],
  ['rollback','仅按用户明确指定的原 runId 预检并单独审批恢复。',{runId:string}]
]
export function createProjectTools({options,guarded,guardedWrite}:OpsToolContext):McpToolDefinition[] {
  return specs.map(([op,description,fields,required=Object.keys(fields)])=>{
    const name='ops_project_release_'+op
    const write=op==='execute'||op==='rollback'
    const properties={connectionId:CONNECTION_ID,...fields}
    const handler=async(args:Record<string,unknown>,mark?:(v:'allowed'|'denied')=>void)=>{
      if (Object.keys(args).some(k=>!Object.hasOwn(properties,k)) || required.some(k=>!Object.hasOwn(args,k))) throw Error('项目工具参数无效')
      const connectionId=requiredString(args,'connectionId')
      const revision=options.scopeRevision?.(connectionId)
      const signal=options.taskSignal?.()
      let includesRecovery=false
      if (!signal || !revision) throw Error('请先选择具体 SSH 目标')
      const auth:ProjectAuth={origin:'agent',owner:connectionId,signal,
        check(spec) {
          assertInScope(options.scope(),connectionId)
          const policy=options.getPolicy?.()
          if (spec.connectionId!==connectionId || spec.revision!==revision || options.scopeRevision?.(connectionId)!==revision ||
            options.taskSignal?.()!==signal || signal.aborted || (write && (options.taskWriteBlock?.() ||
              (policy && (isWriteToolDenied(policy,name) ||
                (includesRecovery && isWriteToolDenied(policy,'ops_project_release_rollback'))))))) throw Error('项目目标或任务授权已变化')
        },
        async approve(plan,deploymentApprovalId) {
          includesRecovery=plan.autoRollback
          const policy=options.getPolicy?.()
          if (!write || (plan.autoRollback && policy && isWriteToolDenied(policy,'ops_project_release_rollback'))) return false
          const ok=await options.requestApproval({kind:'execute',connectionId,title:plan.rollbackOf?'项目恢复':'项目发布',
            detail:approvalText(plan),deploymentApprovalId,deploymentEnv:plan.spec.env})
          mark?.(ok?'allowed':'denied')
          return ok
        }}
      if (op==='plan') {
        const {connectionId:_id,...request}=args
        const plan=await planProject({...request,revision} as ProjectRequest,auth)
        return {...plan,summary:approvalText(plan)}
      }
      if (op==='verify') return verifyProject(requiredString(args,'runId'),auth)
      const binding=op==='rollback'?await planProject(requiredString(args,'runId'),auth):
        {planId:requiredString(args,'planId'),planHash:requiredString(args,'planHash')}
      const result=await executeProject(binding.planId,binding.planHash,auth)
      return {...result,summary:result.summary+' · 运行编号 '+result.runId}
    }
    return {name,description,...(write&&{write:true}),inputSchema:{type:'object',properties,
      required:['connectionId',...required],additionalProperties:false},
      handler:write?guardedWrite(name,handler):guarded(name,handler)}
  })
}
