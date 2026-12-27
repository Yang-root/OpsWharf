import {useEffect, useState} from 'react'
import {History, X} from 'lucide-react'
import type {AgentTaskSummary} from '@shared/api'
import {notify} from '../../lib/feedback'
import {useAgentTaskStore} from '../../stores/agent-task.store'
import {AgentTaskProgress,TASK_STATUS_LABEL} from './AgentTaskProgress'

// Keep the listener mounted even when the Agent drawer is closed.
export function BackgroundTaskNotices() {
  useEffect(()=>window.api.agentTask.onEvent(({event,background})=>{
    if (!background) return
    if (event.type==='approval' && event.payload.status==='requested') {
      notify('后台任务等待审批，请打开 Agent 核对操作。','info')
    }
    if (event.type==='finished') {
      const status=event.payload.status
      notify('后台任务'+TASK_STATUS_LABEL[status]+'，可从 Agent 任务记录查看。',
        status==='succeeded'?'success':status==='failed'?'error':'info')
    }
  }),[])
  return null
}

export function AgentTaskHistory() {
  const [open,setOpen]=useState(false)
  const [rows,setRows]=useState<AgentTaskSummary[]|null>(null)
  const [chosen,setChosen]=useState<string>()
  const [error,setError]=useState('')
  useEffect(()=>{
    if (!open) return
    let live=true
    let version=0
    const load=()=>{
      const request=++version
      void window.api.agentTask.list({limit:50}).then(items=>{
        if (live && request===version) {setRows(items);setError('')}
      }).catch(()=>{if (live && request===version) setError('读取任务失败，请重新打开任务记录。')})
    }
    load()
    const unsubscribe=window.api.agentTask.onEvent(({event})=>{
      if (['background','finished','approval','step_updated','plan_updated'].includes(event.type)) load()
    })
    return ()=>{live=false;unsubscribe()}
  },[open])
  function show(id:string) {
    const existing=document.querySelector<HTMLElement>('[data-agent-task=progress][data-task-id="'+CSS.escape(id)+'"]')
    if (existing && !existing.closest('[data-task-history]')) {
      useAgentTaskStore.getState().setCollapsed(id,false)
      setOpen(false)
      existing.scrollIntoView({block:'center'})
      existing.animate([{opacity:0.4},{opacity:1}],{duration:400})
    } else setChosen(id)
  }
  return <>
    <button type="button" className="btn btn-ghost h-8 w-8 p-0" aria-label="任务记录" title="任务记录"
      aria-expanded={open} onClick={()=>{setChosen(undefined);setOpen(!open)}}><History size={16}/></button>
    {open && <section data-task-history aria-label="Agent 任务记录"
      className="absolute inset-x-2 top-14 z-30 max-h-[75%] overflow-auto rounded-xl border border-line bg-panel p-3 shadow-lg">
      <div className="mb-2 flex items-center justify-between gap-2">
        <strong className="text-sm">任务记录</strong>
        <button type="button" aria-label="关闭任务记录" onClick={()=>setOpen(false)}><X size={16}/></button>
      </div>
      {error && <p role="alert">{error}</p>}
      {chosen ? <>
        <button className="mb-2 text-xs text-brand" onClick={()=>setChosen(undefined)}>返回列表</button>
        <p className="mb-2 break-words text-xs">{rows?.find(r=>r.id===chosen)?.title}</p>
        <AgentTaskProgress taskId={chosen} onResumed={()=>setOpen(false)}/>
      </> : <>
        {!error && !rows?.length && <p className="text-xs text-muted">{rows?'暂无任务':'正在读取任务…'}</p>}
        {rows?.map(r=><button type="button" key={r.id} onClick={()=>show(r.id)}
          className="block w-full rounded-lg px-2 py-2 text-left text-xs hover:bg-panel-soft">
          <span className="block truncate">{r.title}</span>
          <span className="text-muted">{r.backgroundAt!==undefined?'后台 · ':''}{TASK_STATUS_LABEL[r.status]} · {r.doneCount}/{r.stepCount} · {new Date(r.createdAt).toLocaleString()}</span>
        </button>)}
      </>}
    </section>}
  </>
}
