import { useEffect, useState } from 'react'
import type { IncidentDetail, InvestigationInput, InvestigationReport, ProbeKind, TopologyState } from '@shared/incidents'
import { confirmAction } from '../../lib/feedback'
import { topologySelection } from '../../lib/investigation-topology'
import { HostCheckDetail, LogAnalysisDetail, partialHostCheck } from '../insights/AnalysisDetails'
import { TopologyPath } from './ServiceTopologyPanel'

const symptoms = { auto: '根据告警判断', slow: '响应变慢', unavailable: '服务不可用' }
const probes: Record<ProbeKind, string> = {
  host: '主机资源', systemLog: '系统日志', docker: '容器状态', containerLog: '异常容器日志',
  capacity: '数据库连接', activity: '长查询', locks: '锁等待', redisMemory: 'Redis 内存', redisClients: 'Redis 连接'
}
const statuses = { ok: '已采集', signal: '有线索', missing: '缺少数据' }
const endings = { complete: '取证结束', budget: '达到步数上限', timeout: '采集超时' }
const secondary = 'btn btn-secondary h-8 px-3 text-[12px]'
type Connections = IncidentDetail['connections']

function Report({ report, connections }: { report: InvestigationReport; connections: Connections }) {
  return <div data-investigation className="select-text space-y-2 border-t border-line pt-2">
    <div className="flex flex-wrap items-center gap-2">
      <strong>最近一次取证</strong>
      <span className="text-muted">{new Date(report.finishedAt).toLocaleString()}</span>
      <span className={'chip ml-auto ' + (report.stop === 'complete' ? '' : 'chip-warn')}>
        {endings[report.stop]} · {report.steps.length} 步
      </span>
    </div>
    {report.topology && <p className="break-all">
      取证时的服务 · <strong>{report.topology.name}</strong>
      <span className="text-muted" title={report.topology.revision}> · 版本 {report.topology.revision.slice(0,8)}</span>
    </p>}
    <ol className="max-h-72 space-y-2 overflow-auto">
      {report.steps.map((step, i) => <li key={i} className="rounded-md bg-brand-soft/30 p-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <strong>{i + 1}. {probes[step.kind]}</strong>
          <span className="text-muted" title={step.connectionId}>
            {connections.find(c => c.id === step.connectionId)?.name ?? step.connectionId}
          </span>
          <time className="ml-auto text-muted">{new Date(step.at).toLocaleTimeString()}</time>
          <span className={'chip ' + (step.status === 'ok' ? '' : 'chip-warn')}>{statuses[step.status]}</span>
        </div>
        <p className="text-muted">{step.reason}</p>
        <p>{step.summary}</p>
      </li>)}
    </ol>
    {report.hostCheck && <section aria-label="本次主机排查"
      className="space-y-2 rounded-md border border-line p-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-medium">主机排查</h4>
        {partialHostCheck(report.hostCheck) && <span className="text-danger">部分步骤失败或跳过</span>}
        <span className="ml-auto text-muted">复用本次连接与主机采样</span>
      </div>
      <HostCheckDetail check={report.hostCheck} />
    </section>}
    {report.steps.map((step, i) => step.logAnalysis && <section key={i} aria-label="容器日志分析"
      className="space-y-2 text-[12px]">
      <h4 className="font-medium">容器日志分析</h4>
      <LogAnalysisDetail logs={step.logAnalysis} />
    </section>)}
    <h4 className="font-medium">候选原因</h4>
    {!report.hypotheses.length && <p className="text-muted">现有证据不足以判断原因。</p>}
    {report.hypotheses.map((text, i) => <p key={i}>{text}</p>)}
    {!!report.gaps.length && <><h4 className="font-medium">证据缺口</h4>
      {report.gaps.map((text, i) => <p key={i} className="text-muted">{text}</p>)}</>}
    {!!report.next.length && <><h4 className="font-medium">下一步</h4>
      {report.next.map((text, i) => <p key={i}>{text}</p>)}</>}
  </div>
}

export function IncidentInvestigationView({ item, clock, expanded, toggle, submit, topologyToken }: {
  item: IncidentDetail
  topologyToken: string
  clock: number
  expanded: boolean
  toggle: () => void
  submit: (input: InvestigationInput) => Promise<void>
}) {
  const [symptom, setSymptom] = useState<keyof typeof symptoms>('auto')
  const [databaseId, setDatabaseId] = useState('')
  const [redisId, setRedisId] = useState('')
  const [topology, setTopology] = useState<TopologyState | null>()
  const [choice, setChoice] = useState<string>()
  const [busy, setBusy] = useState(false)
  const target = item.connections.find(c => c.id === item.connectionId)
  const ssh = target?.type === 'ssh'
  useEffect(() => {
    if (!expanded || !ssh) return
    let active = true
    setTopology(undefined)
    setChoice(undefined)
    window.api.incidents.topology().then(result => {
      if (active) setTopology(result.ok ? result.data : null)
    }).catch(() => { if (active) setTopology(null) })
    return () => { active = false }
  }, [expanded,ssh,item.connectionId,topologyToken])
  const loading = ssh && topology === undefined
  const { routes, invalidCount, unavailable, selected, route, needsChoice } =
    topologySelection(topology,item.connectionId,choice)
  const peers = ssh ? item.connections.filter(c => c.env === target.env) : []
  const databases = peers.filter(c => c.type === 'mysql' || c.type === 'postgres')
  const caches = peers.filter(c => c.type === 'redis')
  const database = route ? topology?.connections.find(c => c.id === route.databaseId) : databases.find(c => c.id === databaseId)
  const redis = route ? topology?.connections.find(c => c.id === route.redisId) : caches.find(c => c.id === redisId)
  const retry = Math.ceil((item.plan.retryAt - clock) / 1000)
  const report = item.lastInvestigation
  const scope = route ? '按「' + route.name + '」检查主机资源和系统日志，容器及日志仅限项目「' + route.project +
    '」' + (route.service ? '下的「' + route.service + '」服务' : '内所有服务') + '，最多抽查一个异常容器。'
    : ssh ? '先查主机资源，再按需读取系统日志、Docker 状态和一个异常容器的日志尾部。'
    : '先查数据库连接容量，再按需统计长查询和锁等待。'

  async function start() {
    if (!target || busy || loading || needsChoice || item.plan.blocked || retry > 0) return
    if (!await confirmAction({
      title: '发起只读动态取证？', confirmLabel: '确认取证',
      message: target.env + ' · ' + target.name + ' · ' + symptoms[symptom] + '。' + scope +
        (database ? '按需检查「' + database.name + '」的连接、长查询和锁等待。' : '') +
        (redis ? '按需检查「' + redis.name + '」的内存和连接。' : '') +
        '最多 7 步，等待上限 30 秒。仅保存脱敏报告，不执行修复。与普通诊断共用 60 秒冷却。'
    })) return
    setBusy(true)
    try {
      const dependencies = route ? { topologyId:route.id, topologyRevision:route.revision }
        : { ...(database && { databaseId:database.id }), ...(redis && { redisId:redis.id }) }
      await submit({ incidentId: item.id, version: item.version, connectionId: target.id, symptom, ...dependencies })
    } finally { setBusy(false) }
  }

  function dependency(label: string, choices: Connections, id: string, change: (id: string) => void) {
    return <label className="min-w-0">{label}
      <select aria-label={label} className="field mt-1" disabled={!choices.length}
        value={id} onChange={e => change(e.target.value)}>
        <option value="">{choices.length ? '不检查' : '暂无同环境连接'}</option>
        {choices.map(c => <option key={c.id} value={c.id}>{c.name} · {c.type}</option>)}
      </select>
    </label>
  }

  return <section aria-label="动态取证" className="space-y-2 rounded-lg border border-line p-3 leading-5">
    <div className="flex flex-wrap items-center gap-2">
      <strong>动态取证</strong>
      <span className="text-muted">{report ? '已有报告 · ' + report.steps.length + ' 步' : '根据现场数据选择下一步'}</span>
      <button className={secondary + ' ml-auto'} aria-expanded={expanded} onClick={toggle}>
        {expanded ? '收起取证' : report ? '查看取证' : '展开取证'}
      </button>
    </div>
    {expanded && <>
      {item.plan.blocked ? <p className="text-muted">{item.plan.blocked}</p> :
        retry > 0 && report ? <p className="text-muted">诊断冷却中，{retry} 秒后可重新选择检查范围。</p> : <>
        {loading && <p className="text-muted">正在核对服务拓扑…</p>}
        {ssh && topology === null && <p role="alert" className="text-danger">拓扑读取失败。可手动选择依赖，或收起后重新展开。</p>}
        {ssh && topology && !invalidCount && !routes.length && <p className="text-muted">此主机暂无拓扑，可手动选择依赖或在事件中心顶部配置服务拓扑。</p>}
        {ssh && invalidCount > 0 && <p className="text-danger">已排除 {invalidCount} 条失效关系，请在服务拓扑中重新核对。</p>}
        {ssh && (unavailable || !!routes.length) && <label className="block">取证拓扑
          <select aria-label="取证拓扑" className="field mt-1" value={selected} onChange={e => setChoice(e.target.value)}>
            {unavailable ? <option value="choose" disabled>拓扑不可用，请重新选择范围</option>
              : routes.length > 1 && <option value="choose" disabled>多个服务共用主机，请选择范围</option>}
            {routes.map(r => <option key={r.id} value={r.id}>{r.name} · {r.project}{r.service && ' / ' + r.service}</option>)}
            <option value="">手动选择依赖 · 检查整台主机</option>
          </select>
        </label>}
        {topology && route && <TopologyPath state={topology} route={route} />}
        {!loading && !needsChoice && <p className="text-muted">{scope}最多 7 步，等待上限 30 秒。</p>}
        {ssh && !loading && !selected && <div className="grid grid-cols-2 gap-2">
          {dependency('依赖数据库', databases, database?.id ?? '', setDatabaseId)}
          {dependency('依赖缓存', caches, redis?.id ?? '', setRedisId)}
        </div>}
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2">
            <span className="shrink-0">症状</span>
            <select aria-label="取证症状" className="field min-w-0" value={symptom}
              onChange={e => setSymptom(e.target.value as keyof typeof symptoms)}>
              {Object.entries(symptoms).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <button className={secondary} disabled={!target || loading || needsChoice || retry > 0 || busy} onClick={() => void start()}>
            {busy ? '取证中…' : retry > 0 ? '冷却 ' + retry + ' 秒' : '开始取证'}
          </button>
        </div>
      </>}
      {report && <Report report={report} connections={item.connections} />}
    </>}
  </section>
}
