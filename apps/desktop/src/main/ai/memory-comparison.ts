import { hostPercent } from '../../shared/host-metrics'
import { maskSensitive } from './mask'

export function isMemoryComparison(text: string): boolean {
  if (text.length > 90) return false
  return /^(?:请|帮我|表格|用|按|列|显示|对比|比较|查看|查询|看看|查一下|统计|汇总|一下|当前|现在|已选|选中|范围内|的|把|\s)*(?:各台|每台|全部|所有|这几台|全部已选|已选的|多台)(?:SSH\s*)?(?:主机|服务器|机器)(?:当前|现在|的|\s)*内存(?:已用|使用|占用|用了|用量|率|情况|多少|对比|比较|汇总|表格|列出|用|以|显示|，|,|[？?。！\s])*$/i.test(text.trim())
}

export interface MemoryTarget { id:string, name:string, ssh:boolean }
export interface MemoryRow { label:string, value:string, time:string, percent?:number }

function memoryRow(data: unknown): Pick<MemoryRow,'value'|'percent'> | undefined {
  const sample = data as {ok?:boolean,memoryUsed?:number,memoryTotal?:number} | null
  if (!sample || sample.ok === false) return
  const pct = hostPercent(sample.memoryUsed,sample.memoryTotal)
  if (pct === null) return
  const size = (n:number) => (n > 0 && n < 1048576) ? '<1' : String(Math.round(n / 1048576))
  return {value:size(sample.memoryUsed!) + ' / ' + size(sample.memoryTotal!),percent:pct}
}

export async function compareMemory(targets:MemoryTarget[], options:{
  read:(input:{connectionId:string})=>Promise<unknown>
  active:()=>boolean
  backoff:()=>Promise<void>
}) {
  const rows: MemoryRow[]=[]
  for (const [i,target] of targets.entries()) {
    const name=maskSensitive(target.name).replace(/[\r\n|\\\x60_*<>\[\]]/g,' ').trim().slice(0,48)
    const row:MemoryRow={label:(i+1)+' · '+(name || '未命名'),value:'未采集',time:'—'}
    rows.push(row)
    if (!target.ssh) {row.value='非 SSH 连接';continue}
    for (let attempt=0;attempt<2 && options.active();attempt++) {
      try {
        const sample=memoryRow(await options.read({connectionId:target.id}))
        row.time=new Date().toISOString().slice(11,19)
        if (sample) Object.assign(row,sample)
        else row.value='数据缺失'
        break
      } catch (error) {
        const reason=error instanceof Error ? error.message : String(error)
        if (/权限|拒绝|未授权|认证|denied|forbidden|unauthorized/i.test(reason)) { row.value='无读取权限';break }
        if (!/超时|timed? ?out|ECONNRESET/i.test(reason)) {row.value='读取失败';break}
        row.value=/ECONNRESET/i.test(reason)?'连接中断':'采样超时'
        if (!attempt && options.active()) await options.backoff()
      }
    }
  }
  const valid=rows.filter(row=>row.percent!==undefined)
  const summary='已取得 '+valid.length+' / '+rows.length+' 台主机的内存用量。'
  const highest=valid.reduce<MemoryRow|undefined>((max,row)=>!max || row.percent!>max.percent! ? row : max,undefined)
  const complete=rows.length>0 && valid.length===rows.length
  const note=complete && highest && valid.filter(row=>row.percent===highest.percent).length===1 && rows.length>1
    ? '使用率最高的是 '+highest.label+'（'+highest.percent!.toFixed(1)+'%）。'
    : complete ? '' : '其余目标状态未知，请核对未完成项。'
  return {rows,complete,summary:summary+note,answer:[
    summary+note,'','| 主机 | 已用 / 总量（MiB） | 使用率 | 采样完成（UTC） |','|---|---|---|---|',
    ...rows.map(row=>'| '+row.label+' | '+row.value+' | '+(row.percent===undefined?'—':row.percent.toFixed(1)+'%')+' | '+row.time+' |')
  ].join('\n')}
}

/** A narrow follow-up refers to the displayed sample. A new query always resamples. */
export function memoryFollowUp(text:string,rows:MemoryRow[]):string | undefined {
  if (text.length>90) return
  const name=text.trim().match(/^(?:只说|只看|只要|上次|刚才|那|其中|\s)*(?:第(\d+)台|([\p{L}\d_.-]{1,48}?))\s*(?:的\s*)?(?:内存|使用率|内存使用率|值|占用|呢|是多少|是多少了|多少)(?:呢|是多少)?[？?。！\s]*$/u)
  if (!name || /当前|现在|再查|刷新|重新/.test(text)) return
  if (name[1] && Number(name[1])<1) return
  const matches=name[1]? rows.slice(Number(name[1])-1,Number(name[1])) :
    rows.filter(row=>row.label.split(' · ')[1]===name[2])
  if (matches.length>1) return '同名主机有多台，请指定表格中的序号。'
  const row=matches[0]
  if (!row) return
  return '上次采样中，'+row.label+(row.percent===undefined?' '+row.value+'，使用率未知。':
    ' 的内存使用率为 '+row.percent.toFixed(1)+'%（'+row.value+' MiB）。')
}
