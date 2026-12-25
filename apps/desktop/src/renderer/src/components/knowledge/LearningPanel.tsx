import { useEffect, useState } from 'react'
import { ArrowLeft, CheckCircle2, History } from 'lucide-react'
import type { LearningChange, LearningKind, LearningOverview, LearningView } from '@shared/api'
import { confirmAction } from '../../lib/feedback'
import { useUiStore } from '../../stores/ui.store'
import { useConnectionStore } from '../../stores/connection.store'

const states = {draft:'草稿',pending_review:'待审核',approved:'已审核',rejected:'已驳回',withdrawn:'已撤回'}
const kinds = {knowledge:'知识',runbook:'只读手册',skill:'排查技能',risk_rule:'风险提示'}
const outcomes = {succeeded:'成功',partial:'部分完成',failed:'失败',manual_takeover:'人工接管'}
const date = (v:number)=>new Date(v).toLocaleString('zh-CN',{hour12:false})
const ratio = (n:number,d:number)=>d ? Math.round(n/d*100)+'%' : '—'

function Metrics({m}:{m:LearningOverview['metrics']}) {
  const stats = [['任务成功',ratio(m.success,m.total)],['步骤一次通过',ratio(m.firstPass,m.steps)],
    ['重试 / 重规划',m.retries+' / '+m.replans],['审批拒绝',ratio(m.denied,m.approvals)],
    ['回滚调用',ratio(m.rollbacks,m.total)],['人工接管',ratio(m.takeovers,m.total)],['经验命中',ratio(m.hits,m.lookups)],
    ['纠正或无效',ratio(m.corrections,m.feedback)],['同类任务步骤变化',m.stepDelta?.toFixed(1) ?? '—']]
  return <details className="rounded-xl border border-line bg-panel p-3 text-xs">
    <summary className="cursor-pointer">学习效果 · {m.total} 次复盘 · {m.hits} 次推荐</summary>
    <div className="mt-3 grid grid-cols-3 gap-3">{stats.map(([label,value])=>
      <div key={label}><p className="text-muted">{label}</p><strong className="text-base tabular-nums">{value}</strong></div>)}</div>
    <p className="mt-2 text-muted">统计当前保留的任务。命中表示推荐过经验，纠正比例按有反馈的条目计算。无样本时显示 —。</p>
  </details>
}

type Edit = Omit<LearningChange,'revision'|'taskId'>
function Review({row,change,busy,auto}:{row:LearningView;change:(v:Edit)=>void;busy:boolean;auto:boolean}) {
  const {candidate:c,reflection:r}=row
  const connections=useConnectionStore(s=>s.items)
  const [title,setTitle]=useState(c.title)
  const [content,setContent]=useState(c.content)
  const [kind,setKind]=useState(c.kind)
  const [correction,setCorrection]=useState('')
  const [editing,setEditing]=useState(false)
  const action=(label:string,edit:Edit,primary=false,disabled=false)=>
    <button type="button" className={'btn h-7 px-2 text-xs '+(primary?'btn-primary':'btn-secondary')}
      disabled={disabled} onClick={()=>change(edit)}>{label}</button>
  const targets=r.targets.map(t=>(connections.find(x=>x.id===t.id)?.name ?? t.id)+' · '+(t.env ?? '未知环境'))
  return <fieldset disabled={busy} className="min-w-0 space-y-4 text-xs" data-learning-detail={r.taskId}>
    <header>
      <div className="flex flex-wrap items-center gap-2">
        <span className="chip bg-brand-soft text-brand">{row.active?'已生效': c.status==='draft' && r.outcome==='succeeded' && r.steps.some(s=>s.write) ? '仅留存' : c.status==='pending_review' && c.evaluation && !c.evaluation.passed ? '校验未通过' : states[c.status]}</span>
        <span>{kinds[c.kind]} · v{c.version}</span>
        <span className="text-muted">置信度 {c.confidence}%</span>
        {c.reviewedBy && <span className="text-muted">{c.reviewedBy}</span>}
      </div>
      <h2 className="mt-2 break-words text-base font-semibold">{c.title}</h2>
      <p className="mt-1 break-all text-muted">{targets.join('、') || '未选择连接'}</p>
      <p className="mt-1 text-muted">{date(r.createdAt)} · {r.status==='cancelled'?'已取消':outcomes[r.outcome]} · {r.summary}</p>
    </header>
    <div className="space-y-2 rounded-xl bg-canvas p-3">
      <h3 className="font-semibold">候选内容</h3>
      <p className="break-words leading-5">{c.content}</p>
      {c.kind==='runbook' && <p className="text-muted">手册只提供只读步骤，服务单元在使用时指定。</p>}
      {c.expiresAt && <p className="text-muted">有效期至 {date(c.expiresAt)}</p>}
      {c.status==='draft' && r.outcome==='succeeded' && r.steps.some(s=>s.write) &&
        <p className="text-warn">含写入步骤的案例仅留存为草稿，不自动推荐；后续变更仍需重新预览与审批。</p>}
      {row.blockers.map(b=><p key={b} className="text-danger">{b}</p>)}
      {editing ? <div className="space-y-2">
        <select className="field" aria-label="候选类型" value={kind} onChange={e=>setKind(e.target.value as LearningKind)}>
          {(Object.keys(kinds) as LearningKind[]).filter(k=>r.outcome==='succeeded' ?
            k!=='risk_rule' && (k!=='runbook'||row.canRunbook) : k==='risk_rule').map(k=><option key={k} value={k}>{kinds[k]}</option>)}
        </select>
        <input className="field w-full" aria-label="经验标题" maxLength={80} value={title} onChange={e=>setTitle(e.target.value)}/>
        <textarea className="field min-h-24 w-full" aria-label="经验内容" maxLength={500} value={content} onChange={e=>setContent(e.target.value)}/>
        <p>保存将停用旧版本，修订后需重新审核。请勿填写凭据、地址或原始命令。</p>
        {action('保存修订',{action:'edit',title,content,kind},true,!title.trim()||!content.trim())}
        <button type="button" className="btn btn-ghost text-xs" onClick={()=>setEditing(false)}>取消</button>
      </div> : <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary h-7 px-2 text-xs" onClick={()=>setEditing(true)}>编辑</button>
        {!auto && c.status==='draft' && action('提交审核',{action:'submit'},true,!!row.blockers.length)}
        {!auto && ['pending_review','approved'].includes(c.status) && action('离线评测',{action:'evaluate'})}
        {!auto && c.status==='pending_review' && <>
          {action('审核并发布',{action:'publish'},true,!!row.blockers.length)}
          {action('驳回',{action:'reject'})}
        </>}
        {(auto ? c.status==='approved' : ['pending_review','approved'].includes(c.status)) && action('撤回',{action:'withdraw'})}
        {action('删除复盘',{action:'delete'})}
      </div>}
    </div>
    {c.evaluation && <section className="space-y-1" data-learning-evaluation={String(c.evaluation.passed)}>
      <h3 className="font-semibold">{c.evaluation.passed?'评测通过':'评测未通过'} · {date(c.evaluation.at)}</h3>
      {c.evaluation.checks.map(x=><p key={x.name} className={x.passed?'text-muted':'text-danger'}>
        {x.passed?'通过':'失败'} · {x.name} · {x.detail}</p>)}
    </section>}
    <section className="space-y-2">
      <h3 className="font-semibold">执行证据与风险</h3>
      <p className="break-all text-muted">任务 {r.taskId}</p>
      {r.steps.map(s=><p key={s.seq} title={'event:'+r.taskId+':'+s.seq} className="flex items-center gap-2">
        <span className="text-muted">#{s.seq}</span>{s.label}{s.write?' · 写入':''}
        {s.ok?<CheckCircle2 size={13} className="text-success"/>:<span className="text-danger">未确认</span>}
      </p>)}
      {[...r.failureReasons,...r.risks].map(x=><p key={x} className="text-warn">{x}</p>)}
      {r.reused.map(x=><p key={x} className="break-all text-muted">推荐来源 {x}</p>)}
    </section>
    {!editing && <section className="space-y-2 border-t border-line pt-3">
      <h3 className="font-semibold">反馈与纠正</h3>
      <div className="flex flex-wrap items-center gap-2">
        {action('点赞',{action:'feedback',feedback:'like'})}
        {action('验证有效',{action:'feedback',feedback:'verified'})}
        {action('标记无效',{action:'feedback',feedback:'invalid'})}
        <select aria-label="反馈评分" className="field" value={c.rating ?? ''} onChange={e=>change({action:'feedback',rating:Number(e.target.value)})}>
          <option disabled value="">评分</option>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n} 分</option>)}
        </select>
      </div>
      <textarea className="field min-h-16 w-full" maxLength={500} value={correction} aria-label="纠正内容"
        placeholder="写下可验证的修正方法。提交后替换正文并重新校验。" onChange={e=>setCorrection(e.target.value)}/>
      {action('提交纠正',{action:'feedback',feedback:'incorrect',correction},false,!correction.trim())}
    </section>}
    <details><summary className="cursor-pointer font-semibold">复盘记录 · {row.audit.length}</summary>
      <p className="mt-2 break-all text-muted">经验 {c.id}{c.reviewedBy && ' · '+c.reviewedBy}</p>
      {c.evaluation && <p className="break-all text-muted">评测 {c.evaluation.id}</p>}
      {[...row.audit].reverse().map((log,i)=><p key={i} className="mt-1">{date(log.at)} · v{log.version} · {log.action}</p>)}
    </details>
  </fieldset>
}

export function LearningPanel({taskId}:{taskId?:string}) {
  const [data,setData]=useState<LearningOverview>()
  const [selected,setSelected]=useState(taskId)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [filter,setFilter]=useState('')
  const auto = data?.autoEnabled !== false
  const rows=data?.entries.filter(e=>!filter || e.candidate.status===filter)
  const row=selected ? rows?.find(e=>e.reflection.taskId===selected) : rows?.[0]
  async function load() {
    setBusy(true)
    setError('')
    try { setData(await window.api.learning.overview()) }
    catch { setError('复盘读取失败，请检查本地任务与知识库数据。') }
    finally { setBusy(false) }
  }
  useEffect(()=>{void load()},[])
  async function toggleAuto(enabled:boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    try { setData(await window.api.learning.setAuto(enabled)) }
    catch { setError('自动学习设置失败，请稍后重试。') }
    finally { setBusy(false) }
  }
  async function change(edit:Edit) {
    if (!row || busy) return
    setBusy(true)
    setError('')
    try {
      const deleting=edit.action==='delete'
      if ((deleting || edit.action==='publish') && !await confirmAction({
        title:deleting?'删除此复盘和候选经验？':'审核并发布经验？',
        message:deleting?'该经验将退出检索。原任务执行记录仍保留。':'请核对正文、范围和工具证据。通过离线评测后，同范围任务可在 30 天内检索此经验。',
        confirmLabel:deleting?'确认删除':'确认发布',danger:deleting
      })) return
      const next=await window.api.learning.change({...edit,taskId:row.reflection.taskId,revision:row.revision})
      setData(next)
      if (deleting) setSelected(undefined)
      else {
        setFilter('')
        setSelected(row.reflection.taskId)
      }
    } catch (cause) { setError(cause instanceof Error?cause.message:'操作失败，请刷新复盘') }
    finally {setBusy(false)}
  }
  return <div className="mx-auto flex h-full max-w-[1180px] flex-col gap-3 overflow-auto p-4" data-learning-panel>
    <header className="flex flex-wrap items-center gap-3">
      <button type="button" className="btn btn-ghost text-xs" onClick={()=>useUiStore.getState().setView('knowledge')}><ArrowLeft size={14}/>知识库</button>
      <h1 className="flex items-center gap-2 text-page-title"><History size={16}/>任务复盘</h1>
      <label className="ml-auto flex items-center gap-1.5 text-xs text-muted">
        <input type="checkbox" aria-label="自动学习" checked={auto} disabled={busy}
          onChange={e=>void toggleAuto(e.target.checked)}/>
        自动学习
      </label>
      <button className="btn btn-secondary text-xs" disabled={busy} onClick={()=>void load()}>刷新</button>
    </header>
    <p className="text-xs leading-5 text-muted">任务结束后自动复盘并校验：只读成功经验自动生效，可在同范围任务中被参考；涉及写入、校验未通过或证据不足的案例仅留存，不会自动改变权限与审批。</p>
    {error && <p role="alert" className="break-words text-xs text-danger">{error}</p>}
    {data && <Metrics m={data.metrics}/>}
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(160px,30%)_1fr] gap-3">
      <aside className="overflow-y-auto rounded-xl border border-line bg-panel p-2">
        <select className="field mb-2 w-full text-xs" aria-label="状态筛选" value={filter}
          onChange={e=>{setFilter(e.target.value);setSelected(undefined)}}>
          <option value="">全部复盘</option>
          {Object.entries(states).map(([key,v])=><option key={key} value={key}>{v}</option>)}
        </select>
        {rows?.map(e=><button key={e.reflection.taskId} disabled={busy} onClick={()=>setSelected(e.reflection.taskId)}
          className={'block w-full rounded-lg p-3 text-left text-xs '+(e===row?'bg-brand-soft text-brand':'hover:bg-canvas')}>
          <p className="truncate font-semibold">{e.candidate.title}</p>
          <p className="mt-1 text-muted">{e.active?'已生效':states[e.candidate.status]} · {date(e.reflection.createdAt)}</p>
        </button>)}
        {rows?.length===0 && <p className="p-3 text-xs text-muted">暂无匹配的复盘</p>}
      </aside>
      <main className="overflow-y-auto rounded-xl border border-line bg-panel p-4">
        {row?<Review key={row.revision} row={row} busy={busy} change={change} auto={auto}/>:
          <p className="text-sm text-muted">{busy?'正在读取复盘…':'没有可显示的记录，请选择已完成的任务。'}</p>}
      </main>
    </div>
  </div>
}
