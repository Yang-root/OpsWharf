import { maskSensitive } from '../ai/mask'
import type { LogProbe } from '../connectors/log-diagnostics.connector'
import { sensitiveText, sshEvidence } from './ssh-evidence'
import { assertConnectionId, assertLogFile, assertServiceUnit } from './service.model'
import { logPlaybooks, type LogTopic } from './log-diagnostics.playbooks'

type Args = Record<string,unknown>
export type LogQuery = LogProbe & {connectionId:string; topic:LogTopic; keyword?:string; pageSize:number}
function integer(n: unknown, fallback: number, max:number) {
  if (n === undefined) return fallback
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > max) throw Error('日志行数或分页大小超出范围')
  return n
}
const iso = /^\d{4}-\d\d-\d\d[T ](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:?\d\d)/
function timestamp(value: string) {
  const stamp = value.match(iso)?.[0]
  if (!stamp) return
  const date = Date.parse(stamp.slice(0,10))
  const ms = Date.parse(stamp.replace(' ','T'))
  if (Number.isFinite(date) && Number.isFinite(ms) && new Date(date).toISOString().startsWith(stamp.slice(0,10))) return ms
}
function bound(value: unknown) {
  if (value === undefined) return
  if (typeof value !== 'string' || value.match(iso)?.[0] !== value || timestamp(value) === undefined)
    throw Error('时间需为含时区的 ISO 8601 时间')
  return timestamp(value)
}

export function validateLogQuery(input:Args): LogQuery | {connectionId:string;cursor:string} {
  const connectionId = assertConnectionId(input.connectionId)
  if (connectionId!==input.connectionId || connectionId.length>128 || /[\x00-\x1f\x7f]/.test(connectionId))
    throw Error('连接标识无效')
  if (input.cursor !== undefined) {
    if (Object.keys(input).length !== 2 || typeof input.cursor!=='string' || !/^[a-f0-9-]{36}$/.test(input.cursor))
      throw Error('翻页仅传连接和原游标')
    return {connectionId,cursor:input.cursor}
  }
  const allowed = ['connectionId','source','name','topic','tail','keyword','since','until','pageSize']
  if (Object.keys(input).some(k=>!allowed.includes(k))) throw Error('存在未允许的日志参数')
  const {source,topic,keyword} = input
  if (typeof topic!=='string' || !Object.hasOwn(logPlaybooks,topic)) throw Error('未知排障剧本')
  if (source!=='file' && source!=='unit' && source!=='docker' && source!=='kernel') throw Error('未知日志源')
  const name = input.name === undefined ? '' : input.name
  if (typeof name!=='string' || name.length>240 || sensitiveText(name) || (source==='kernel' && input.name!==undefined) ||
      (source==='docker' && !/^[a-f0-9]{12,64}$/.test(name)) ||
      (source==='unit' && (!/^[a-zA-Z0-9_][a-zA-Z0-9_.:@-]{0,127}$/.test(name) || assertServiceUnit(name)!==name)) ||
      (source==='file' && (!/^\/var\/log\/(?:[A-Za-z0-9_-]+\/){0,6}(?:[\w.-]+\.log(?:\.\d+)?|messages|syslog|secure|cron)$/.test(name) || assertLogFile(name)!==name)))
    throw Error('请明确指定安全的单元名、容器 ID 或 /var/log 普通日志文件，内核日志无需名称')
  if (keyword!==undefined && (typeof keyword!=='string' || !keyword.trim() || keyword.length>80 ||
      /[\x00-\x1f\x7f]/.test(keyword) || sensitiveText(keyword))) throw Error('请输入不含敏感信息的短关键词')
  const since = bound(input.since), until = bound(input.until)
  if (since!==undefined && until!==undefined && since>until) throw Error('起始时间晚于结束时间')
  return {connectionId,topic:topic as LogTopic,source,name,keyword,tail:integer(input.tail,300,1000),
    pageSize:integer(input.pageSize,10,20),since,until}
}

function object(value:unknown):Args {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw Error('日志回执结构无效')
  return value as Args
}

function logTime(line:string) {
  const direct = timestamp(line.replace(/^\[/,''))
  if (direct!==undefined) return direct
  // Nginx combined logs use an explicit numeric UTC offset.
  const stamp=line.match(/\[(\d\d)\/([A-Z][a-z]{2})\/(\d{4}):(\d\d:\d\d:\d\d) ([+-]\d{4})\]/)
  if (!stamp) return
  const month='Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(stamp[2])+1
  return timestamp(stamp[3]+'-'+String(month).padStart(2,'0')+'-'+stamp[1]+'T'+stamp[4]+stamp[5])
}

export function logEvidence(q:LogQuery, raw:unknown) {
  const data=object(raw)
  const {lines,observedAt,truncated}=data
  if (!Array.isArray(lines) || lines.length>q.tail || typeof truncated!=='boolean' ||
      typeof observedAt!=='number' || !Number.isSafeInteger(observedAt) || observedAt<0 || observedAt>253402300799999)
    throw Error('日志回执结构无效')
  const metrics:Record<string,number>={}
  const sample=object(data.metrics)
  for (const key of ['load1','cores','memAvailableKiB','rootAvailableBytes']) {
    const n=sample[key]
    if (typeof n==='number' && Number.isFinite(n) && n>=0) metrics[key]=n
  }
  const config:Record<string,string>={}
  const state=object(data.config)
  if (q.source==='unit') for (const key of ['LoadState','ActiveState','UnitFileState','Restart']) {
    const value=state[key]
    if (typeof value==='string' && /^(?:active|inactive|failed|activating|deactivating|reloading|loaded|not-found|masked|enabled|disabled|static|always|no|on-(?:failure|success|abnormal|abort|watchdog))$/.test(value))
      config[key]=value
  }
  const rows:{line:number;at:string|null;text:string}[]=[]
  const gaps:string[]=[]
  let skipped=0, hidden=0, shortened=0
  const pem=lines.some(line=>typeof line==='string' && /-----BEGIN |-----END /.test(line))
  for (const [i,line] of lines.entries()) {
    if (typeof line!=='string' || /[\r\n\0]/.test(line)) throw Error('日志行格式无效')
    if (!line.trim()) continue
    const time=logTime(line)
    if (time===undefined && (q.since!==undefined || q.until!==undefined)) { skipped++; continue }
    if (time!==undefined && (time<(q.since??-Infinity) || time>(q.until??Infinity))) continue
    // Redact before matching, clipping and caching. Never expose secret substrings as a search oracle.
    if (pem || line.length>8192 || /[a-z0-9+/_=-]{40,}|(?:密码|私钥|密钥|口令|令牌)|session[_-]?id["']?\s*[:=]|\bpwd["']?\s*[:=]|[?&](?:key|auth|signature|sig)=/i.test(line)) { hidden++;continue }
    const safe=sshEvidence(line,8192)
    if (safe.suspicious || safe.text==='[已脱敏]' || sensitiveText(safe.text)) {hidden++;continue}
    const text=maskSensitive(safe.text)
    const offset=q.keyword ? text.toLowerCase().indexOf(q.keyword.toLowerCase()) : 0
    if (offset<0) continue
    const start=Math.max(0,offset-100)
    if (start || text.length>320) shortened++
    rows.push({line:i+1,at:time===undefined?null:new Date(time).toISOString(),
      text:(start?'…':'')+text.slice(start,start+320)+(text.length>start+320?'…':'')})
  }
  if (truncated) gaps.push('只覆盖日志尾部切片，可能缺少更早记录')
  if (hidden) gaps.push('隔离了敏感、超长或疑似指令行')
  if (skipped) gaps.push('时间范围内无法核对的无时区或无时间行已跳过')
  if (shortened) gaps.push('长行只展示匹配位置附近片段')
  if (!rows.length) gaps.push('当前切片无可展示的匹配，不能判定服务正常')
  if (Object.keys(metrics).length<4) gaps.push('主机采样不完整')
  if (!Object.keys(config).length) gaps.push('未取得单元配置摘要')
  if (rows.some(r=>!r.at)) gaps.push('部分时间未知，仅按原日志行序定位')
  return {rows:rows.reverse(),observedAt:new Date(observedAt).toISOString(),metrics,config,gaps,
    scan:{lines:lines.length,matched:rows.length,truncated,hidden,skipped,shortened}}
}
