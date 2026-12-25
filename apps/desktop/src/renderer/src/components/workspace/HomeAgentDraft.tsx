import { ArrowRight, Sparkles } from 'lucide-react'
import { useAiStore } from '../../stores/ai.store'
import { useLayoutStore } from '../../stores/layout.store'
import { attachmentKey } from '../../lib/draft-files'

const examples = [
  ['排查主机负载', '检查所选主机的负载、内存和磁盘，列出异常和采样依据。'],
  ['核对容器状态', '核对所选主机上的容器状态，列出异常容器及最近的错误。'],
  ['安排每日巡检', '帮我拟一份每天上午 9 点的主机资源巡检计划，先让我核对目标和时间。']
]

/** 只编辑当前任务的草稿。选择目标、附加文件与发送仍由 AiPanel 负责。 */
export function HomeAgentDraft() {
  const draft = useAiStore(s => s.drafts.agent)
  const setDraft = useAiStore(s => s.setDraft)
  const scope = useAiStore(s => s.taskScope)
  const files = useAiStore(s => s.draftFiles[attachmentKey('agent', s.taskEpoch)]?.length ?? 0)
  const busy = useAiStore(s => s.streaming.agent || !!s.approval)

  function openAgent() {
    const layout = useLayoutStore.getState()
    layout.setAiMode('agent')
    layout.setAiCollapsed(false)
  }

  return (
    <section aria-label="准备 Agent 任务" className="mt-6 mb-5">
      <div className="rounded-[20px] border border-line bg-panel p-3 shadow-[var(--app-shadow-card)] transition-shadow focus-within:border-brand/50 focus-within:ring-4 focus-within:ring-brand/10">
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <Sparkles size={16} className="text-brand" />
          <strong>Agent</strong>
          {scope.incident && <span className="chip">事件 {scope.incident.incidentId.slice(0, 8)}</span>}
          <span className="text-muted">{scope.targets.length ? '已选 ' + scope.targets.length + ' 个连接' : '未选择资源'}</span>
          {files > 0 && <span className="chip">{files} 个附件</span>}
        </div>
        <textarea aria-label="运维任务草稿" rows={2} value={draft} readOnly={busy}
          onChange={e => setDraft('agent', e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault()
              openAgent()
            }
          }}
          placeholder="想检查哪台主机，或排查什么问题？"
          className="my-2 block w-full resize-none bg-transparent text-[14px] leading-5 outline-none placeholder:text-muted" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="relative top-[2px] inline-flex h-8 items-center text-[12px] leading-none text-muted">{busy ? '当前任务尚未结束' : '先核对范围，再在助手中发送'}</span>
          <button className="btn btn-primary h-8 w-[100px] gap-1 px-0 text-[12px]" title="Ctrl + Enter" onClick={openAgent}>
            {busy ? '查看任务' : '打开 Agent'} <ArrowRight size={13} />
          </button>
        </div>
      </div>
      {!busy && !draft && !scope.incident && <div className="mt-3 flex flex-wrap justify-center gap-2">
        {examples.map(([name, prompt]) => <button key={name} className="btn btn-secondary text-[12px]"
          onClick={() => setDraft('agent', prompt)}>{name}</button>)}
      </div>}
    </section>
  )
}
