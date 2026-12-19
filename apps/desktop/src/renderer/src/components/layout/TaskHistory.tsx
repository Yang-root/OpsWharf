import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { History, RefreshCw, X } from 'lucide-react'
import { categories, compareTasks, inWindow, keyOf, sources, type TaskDetail, type TaskPage, type TaskRef, type TaskRow } from '@shared/task-history'
import { useUiStore } from '../../stores/ui.store'
import { useFaultStore } from '../../stores/fault.store'
import { useInspectionStore } from '../../stores/inspection.store'
import { useDiagnosisStore } from '../../stores/diagnosis.store'
import { windowTask } from '../../lib/window-tasks'

const envNames = { test: '测试', prod: '生产', local: '本地', unknown: '未记录环境' }
const size = 15
const time = (s: string) => Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString() : '未记录时间'
const label = (r: TaskRow) => [envNames[r.env ?? 'unknown'], r.targets.join('、'), time(r.at)].filter(Boolean).join(' · ')
const tones = { attention: 'text-warn', active: 'text-brand', failed: 'text-danger', finished: 'text-success', stopped: 'text-muted' }
const defaults = { query: '', state: '', source: '', env: '', days: '', page: 0 }
// 仅在窗口内保留筛选，不持久化用户搜索内容。
let previous = defaults

export function TaskHistoryButton({
  compact = false,
  inline = false
}: {
  compact?: boolean
  inline?: boolean
}) {
  const [open, setOpen] = useState(false)
  return <>
    <button
      type="button"
      aria-label="任务记录"
      title="任务记录"
      className={
        inline
          ? 'btn btn-ghost gap-2 text-[12px] text-muted hover:text-ink'
          : 'btn btn-ghost ml-auto h-7 gap-1 px-2 text-[12px]'
      }
      onClick={() => setOpen(true)}
    >
      <History size={inline ? 15 : 13} />{!compact && '任务记录'}
    </button>
    {open && <TaskHistory close={() => setOpen(false)} />}
  </>
}

export function TaskHistory({ close, initial }: { close: () => void; initial?: TaskRef }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [filter, setFilter] = useState(previous)
  const [reload, refresh] = useState(0)
  const [page, setPage] = useState<TaskPage>()
  const [selected, select] = useState(initial)
  const [detail, setDetail] = useState<TaskDetail | null>()
  const [error, fail] = useState('')
  const inspect = useInspectionStore(s => s.history)
  const diagnose = useDiagnosisStore(s => s.history)
  const navigate = useUiStore(s => s.navigate)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    let active = true
    fail('')
    setDetail(undefined)
    if (selected) {
      void window.api.taskHistory.detail({ source: selected.source, id: selected.id }).then(result => {
        if (active) setDetail(result)
      }).catch(() => { if (active) fail('读取记录失败，请检查本地历史。') })
    } else {
      setPage(undefined)
      void window.api.taskHistory.list().then(data => {
        if (active) setPage(data)
      }).catch(() => { if (active) fail('任务记录读取失败，请刷新。') })
    }
    return () => { active = false }
  }, [reload, selected])

  function change(patch: Partial<typeof defaults>) {
    previous = { ...filter, page: 0, ...patch }
    setFilter(previous)
  }
  function open(ref: TaskRef) {
    const { source, id } = ref
    if (source === 'inspection' || source === 'diagnosis') {
      const session = source === 'inspection' ? useInspectionStore.getState() : useDiagnosisStore.getState()
      const index = session.history.findIndex(r => windowTask(r).id === id)
      if (index < 0 || session.running) {
        fail(index < 0 ? '窗口报告已失效。' : '当前任务运行中，请完成后再查看。')
        return
      }
      session.openReport(index)
      useUiStore.getState().setView(source)
      close()
      return
    }
    setDetail(undefined)
    select({ source, id })
  }
  function locate({ source, id }: TaskRef) {
    if (source === 'manual' || source === 'workflow') navigate({ view: 'runbooks', section: source, id })
    if (source === 'fault') {
      void useFaultStore.getState().select(id)
      useUiStore.getState().setView('fault')
    }
    close()
  }

  const rows = [...(page?.items ?? []), ...inspect.map(windowTask), ...diagnose.map(windowTask)]
    .filter(r => (!filter.source || filter.source === r.source) &&
      (!filter.state || filter.state === r.category) &&
      (!filter.env || filter.env === (r.env ?? 'unknown')) &&
      (!filter.days || Date.parse(r.at) >= Date.now() - Number(filter.days) * 86400000) &&
      [r.id, r.title, ...r.targets].join(' ').toLowerCase().includes(filter.query.trim().toLowerCase()))
    .sort(compareTasks)
  const last = Math.max(0, Math.ceil(rows.length / size) - 1)
  const current = Math.min(last, filter.page)
  const field = (name: 'source' | 'state' | 'env' | 'days', title: string, options: Record<string, string>) =>
    <select aria-label={title} className="field h-8 w-auto text-[12px]" value={filter[name]}
      onChange={e => change({ [name]: e.target.value })}>
      <option value="">{title}</option>
      {Object.entries(options).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
    </select>
  return createPortal(<dialog ref={dialog} aria-label="任务记录" onCancel={close}
    onKeyDown={e => e.stopPropagation()}
    className="m-auto w-[830px] max-w-[94vw] rounded-2xl border border-line bg-panel p-0 text-ink shadow-xl backdrop:bg-black/25">
    <div className="flex max-h-[82vh] flex-col text-[13px]">
      <header className="flex items-center gap-2 border-b border-line px-4 py-3">
        {selected && !initial && <button className="btn btn-ghost" onClick={() => select(undefined)}>返回列表</button>}
        <strong>{selected ? sources[selected.source] + ' · 记录详情' : '任务记录'}</strong>
        <button className="icon-btn ml-auto" aria-label="刷新任务记录" onClick={() => refresh(v => v + 1)}><RefreshCw size={15}/></button>
        <button className="icon-btn" aria-label="关闭任务记录" onClick={close}><X size={16}/></button>
      </header>
      {error && <p role="alert" className="px-4 py-3 text-danger">{error}</p>}
      {selected ? <div className="space-y-3 overflow-y-auto break-words p-5">
        {detail ? <>
          <h2 className="text-[15px] font-semibold">{detail.row.title} · {detail.row.state}</h2>
          <p>{label(detail.row)}</p>
          <p className="select-text break-all font-mono text-muted">{detail.row.id}</p>
          {detail.lines.map((line, i) => <p key={i}>{line}</p>)}
          {detail.row.related?.map(ref => <button key={keyOf(ref)} className="btn btn-secondary"
            onClick={() => open(ref)}>查看关联{sources[ref.source]} · {ref.id}</button>)}
          {['manual','workflow','fault'].includes(detail.row.source) &&
            <button className="btn btn-primary" onClick={() => locate(detail.row)}>打开原记录</button>}
        </> : !error && (detail === null ? '记录不存在或已清理，未打开其他任务。' : '读取中…')}
      </div> : <>
        <div className="flex flex-wrap gap-2 px-4 py-3">
          <input className="field h-8 min-w-36 flex-1" placeholder="目标、标题或运行编号" aria-label="搜索任务记录"
            value={filter.query} onChange={e => change({ query: e.target.value })} />
          {field('state','全部状态',categories)}
          {field('source','全部来源',sources)}
          {field('env','全部环境',envNames)}
          {field('days','全部时间',{ 1:'24 小时', 7:'7 天', 30:'30 天' })}
          <button className="btn btn-ghost" onClick={() => change(defaults)}>重置</button>
        </div>
        {page?.unavailable.length ? <p className="px-4 py-2 text-warn">读取失败 · {page.unavailable.map(k => sources[k]).join('、')}</p> : null}
        <div className="min-h-24 overflow-y-auto px-3">
          {page && rows.slice(current * size, (current + 1) * size).map(r =>
            <button key={keyOf(r)} data-task-ref={keyOf(r)} onClick={() => open(r)}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-panel-soft focus-visible:bg-brand-soft">
              <span className="w-20 shrink-0 text-[12px] text-muted">{sources[r.source]}{inWindow(r.source) && <small className="block">本窗口</small>}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{r.title}</span>
                <span className="block truncate text-[12px] text-muted" title={label(r)}>{label(r)}</span>
              </span>
              {r.progress && <span className="text-[12px] text-muted">已处理 {r.progress.processed}{r.progress.total !== null && '/' + r.progress.total}</span>}
              <span className={tones[r.category]}>{r.state}</span>
            </button>)}
          {!error && (!page || !rows.length) && <p className="p-5 text-center text-muted">{page ? '未找到匹配记录' : '读取中…'}</p>}
        </div>
        {page && <footer className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-2 text-[12px] text-muted">
          <span>{rows.length} 条记录 · {time(page.at)} 读取{page.limited.length ? ' · 部分来源仅列前 200 条' : ''}</span>
          <button className="btn btn-ghost ml-auto" disabled={!current} onClick={() => change({ page: current - 1 })}>上一页</button>
          <span>{current+1} / {last+1}</span>
          <button className="btn btn-ghost" disabled={current === last} onClick={() => change({ page: current + 1 })}>下一页</button>
        </footer>}
      </>}
    </div>
  </dialog>, document.body)
}
