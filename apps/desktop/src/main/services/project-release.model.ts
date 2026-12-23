import type { Phase, ProjectPlan, ProjectReceipt, ProjectReport, ProjectSpec } from '../../shared/contracts/project-release'
import { InfraError } from './infra.model'

export interface ProjectAuth {
  origin:'agent'|'ui'
  owner:string
  signal:AbortSignal
  check:(target:ProjectSpec)=>void
  approve:(plan:ProjectPlan,approvalId:string)=>Promise<boolean>
}
export interface Runtime {
  owner:symbol
  auth:ProjectAuth
  report:ProjectReport
  check:()=>void
  phase:(id:Phase,detail:string,receipt?:ProjectReceipt)=>Promise<void>
  automatic:boolean
}
export interface Prepared {
  binding:string
  expiresAt:number
  precheck:string
  artifacts:string[]
  windowSec:number
  previous?:ProjectPlan['previous']
  autoRollback:boolean
  apply:(runtime:Runtime)=>Promise<ProjectReceipt>
}

export class VerifiedFailure extends InfraError {}
export function steps(precheck:string):ProjectPlan['steps'] {
  const phases:[Phase,string,Phase[]][]=[
    ['precheck','目标与制品预检',[]],['approval','审批',['precheck']],
    ['deploy','应用版本',['approval']],['health','健康检查',['deploy']],
    ['observe','观察窗口',['health']],['recovery','失败恢复',['deploy']]
  ]
  return phases.map(([id,label,dependsOn])=>({id,label,dependsOn,
    status:id==='precheck'?'passed':'pending',evidence:id==='precheck'?precheck:''}))
}
export function approvalText(plan:ProjectPlan) {
  const {spec,request,previous}=plan
  return [spec.name + ' · ' + spec.env,spec.targetName + ' · ' + spec.targetId,
    spec.namespace && '命名空间 ' + spec.namespace, request.deployment && request.deployment + ' / ' + request.container,
    (plan.rollbackOf?'恢复至 ':'发布至 ') + request.version,...plan.artifacts,
    request.ticketId && '工单 ' + request.ticketId,plan.steps[0].evidence,
    '观察 ' + plan.windowSec + ' 秒',plan.autoRollback && previous ? '确认失败时自动恢复至 ' + previous.version : '失败转人工核对',
    '计划 ' + plan.planHash].filter(Boolean).join('\n')
}
