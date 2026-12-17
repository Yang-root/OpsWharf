import { useEffect, useRef, useState } from 'react'
import type { ImpactReport, IncidentDetail } from '@shared/incidents'
import { confirmAction } from '../../lib/feedback'

type Service = ImpactReport['items'][number]
const button = 'btn btn-secondary h-8 px-3 text-[12px]'
const source = { ssh:'SSH 主机', redis:'Redis 缓存', mysql:'MySQL 数据库', postgres:'PostgreSQL 数据库' }
const status = {
  abnormal:'发现异常实例', clear:'容器未见异常', empty:'未匹配容器',
  missing:'状态未确定', timeout:'检查超时', stale:'样本已过期'
}
const time = (at: number) => new Date(at).toLocaleString()

export function ServiceImpactView({ item, clock }: { item: IncidentDetail; clock: number }) {
  const [report,setReport] = useState<ImpactReport>()
  const [busy,setBusy] = useState('')
  const [error,setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const target = item.connections.find(c => c.id === item.connectionId)
  if (!target || !Object.hasOwn(source,target.type) || item.status === 'closed') return null
  const request = { incidentId:item.id, version:item.version, connectionId:item.connectionId }
  const api = window.api.incidents

  async function load(service?: Service) {
    if (busy) return
    setBusy(service?.id ?? 'refresh')
    setError('')
    try {
      if (service) {
        const current = await api.topology()
        if (!mounted.current) return
        if (!current.ok) { setError(current.error); setReport(undefined); return }
        const route = current.data.routes.find(r => r.id === service.id && r.revision === service.revision &&
          r.valid && [r.connectionId,r.databaseId,r.redisId].includes(item.connectionId))
        const host = current.data.connections.find(c => c.id === route?.connectionId)
        if (!route || !host) {
          setError('服务关系已变更，请重新查看影响。')
          setReport(undefined)
          return
        }
        const confirmed = await confirmAction({
          title:'检查服务容器？', confirmLabel:'确认检查',
          message:'「' + route.name + '」 · ' + host.env + ' · SSH 主机「' + host.name +
            '」 · Compose 项目「' + route.project + '」 · ' + (route.service ? '服务「' + route.service + '」' : '项目内全部服务') +
            '。仅读取容器状态，不读取日志、数据库或缓存。最多等待 15 秒，同一服务冷却 60 秒。'
        })
        if (!confirmed || !mounted.current) return
      }
      const result = await (service
        ? api.health({ ...request, topologyId:service.id, topologyRevision:service.revision })
        : api.impact(request))
      if (!mounted.current) return
      setReport(result.ok ? result.data : undefined)
      if (!result.ok) setError(result.error)
    } catch {
      setReport(undefined)
      setError('无法读取影响报告，请刷新事件后重试。')
    } finally { setBusy('') }
  }

  return <section aria-label="服务影响面" className="space-y-2 rounded-lg border border-line p-3 leading-5">
    <div className="flex flex-wrap items-center gap-2">
      <strong>服务影响面</strong>
      <span className="text-muted">已登记的直接依赖</span>
      <button className={button + ' ml-auto'} disabled={!!busy} onClick={() => void load()}>
        {busy === 'refresh' ? '读取中…' : report ? '刷新影响' : '查看影响'}
      </button>
      {report && <button className={button} disabled={!!busy} onClick={() => setReport(undefined)}>收起影响</button>}
    </div>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {report && <div data-impact className="space-y-2">
      <p>{source[report.source]} · {target.name} · 可能影响 {report.items.length} 个服务</p>
      <p className="text-muted">{time(report.generatedAt)} · 本地快照。容器状态不能证明业务可用或故障原因。</p>
      {!report.items.length && <p>未找到有效的直接依赖，请核对服务拓扑。</p>}
      <ol className="max-h-[28rem] space-y-2 overflow-auto">
        {report.items.map(service => {
          const { health } = service
          const seconds = Math.ceil((service.retryAt - clock) / 1000)
          const expired = health && clock - health.at > 900000 && health.status !== 'stale'
          return <li data-impact-id={service.id} key={service.id} className="space-y-1 rounded-lg bg-brand-soft/30 p-2">
            <div className="flex flex-wrap items-center gap-2">
              <strong>{service.name}</strong>
              {expired ? <span className="chip chip-warn">已过期，请刷新影响</span> :
                <span className={'chip ' + (service.priority === 1 ? 'chip-danger' : service.priority === 2 ? 'chip-warn' : '')}>
                  优先级 {service.priority}
                </span>}
              <button className={button + ' ml-auto'} disabled={!!busy || seconds > 0} onClick={() => void load(service)}>
                {busy === service.id ? '检查中…' : seconds > 0 ? '冷却 ' + seconds + ' 秒' : '检查容器'}
              </button>
            </div>
            <p>{health ? time(health.at) + ' · ' + status[expired ? 'stale' : health.status] : '尚未检查'}</p>
            {!expired && <>
              {health?.total !== undefined && <p>匹配 {health.total} 个容器{health.unhealthy !== undefined && '，异常 ' + health.unhealthy + ' 个'}</p>}
              <p className="text-muted">{service.reason}</p>
              <p>下一步 · {service.next}</p>
            </>}
          </li>
        })}
      </ol>
    </div>}
  </section>
}
