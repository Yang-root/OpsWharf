import { dialog,type IpcMain,type IpcMainInvokeEvent } from 'electron'
import type { ProjectRequest } from '../../shared/contracts/project-release'
import { projectHistory } from '../models/project-release.repository'
import { executeProject,planProject,projectTargets,requestClusterTicket,verifyProject,projectContainers } from '../services/project-release.service'
import { approvalText,type ProjectAuth } from '../services/project-release.model'

async function interactive<T>(event:IpcMainInvokeEvent,work:(auth:ProjectAuth)=>Promise<T>,confirmedName?:string) {
  const controller=new AbortController()
  const cancel=()=>controller.abort()
  event.sender.once('destroyed',cancel)
  try {
    return await work({origin:'ui',owner:String(event.sender.id),signal:controller.signal,check:()=>controller.signal.throwIfAborted(),
      async approve(plan) {
        if (plan.spec.env==='prod' && confirmedName!==plan.spec.targetName) return false
        const result=await dialog.showMessageBox({type:'warning',title:'项目发布审批',
          message:(plan.spec.env==='prod'?'生产环境二次确认 · ':'')+(plan.rollbackOf?'恢复项目版本？':'执行项目发布？'),
          detail:approvalText(plan),buttons:['取消','确认执行'],defaultId:0,cancelId:0})
        return result.response===1 && !controller.signal.aborted
      }})
  } finally { event.sender.removeListener('destroyed',cancel) }
}
export function registerProjectPipeline(ipc:IpcMain) {
  ipc.handle('project:targets',()=>projectTargets())
  ipc.handle('project:containers',(e,spec)=>interactive(e,auth=>projectContainers(spec,auth)))
  ipc.handle('project:history',()=>projectHistory())
  ipc.handle('project:plan',(e,input:ProjectRequest)=>interactive(e,auth=>planProject(input,auth)))
  ipc.handle('project:rollback',(e,id:string)=>interactive(e,auth=>planProject(id,auth)))
  ipc.handle('project:verify',(e,id:string)=>interactive(e,auth=>verifyProject(id,auth)))
  ipc.handle('project:execute',(e,input)=>interactive(e,auth=>executeProject(input.planId,input.planHash,auth),input.confirmedName))
  ipc.handle('project:ticket',(e,input:ProjectRequest,reason:string)=>interactive(e,auth=>requestClusterTicket(input,reason,auth)))
}
