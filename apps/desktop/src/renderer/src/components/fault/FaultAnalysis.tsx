import type { FaultEvidenceItem } from '@shared/api'
import { formatTime, HostCheckDetail, LogAnalysisDetail, partialHostCheck } from '../insights/AnalysisDetails'

export function FaultAnalysis({ evidence }: { evidence: FaultEvidenceItem[] }) {
  const host = evidence.find(item => item.id === 'diagnosis')
  const check = host?.hostCheck
  const logs = evidence.find(item => item.id === 'logs')?.logAnalysis
  return <>
    {host && check && <section className="card px-3 py-2.5 text-[12px]" aria-label="本次主机排查">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{host.title}</h3>
        {partialHostCheck(check) && <span className="text-danger">部分步骤失败或跳过</span>}
      </div>
      <p className="mt-1 break-words">{host.summary}</p>
      <HostCheckDetail check={check} />
      <p className="mt-2 text-muted">复用本次主机采样 {host.collectedAt && '· ' + formatTime(host.collectedAt)}</p>
    </section>}
    {logs && <section className="space-y-2 text-[12px]" aria-label="容器日志分析">
      <h3 className="font-semibold">容器日志分析</h3>
      <LogAnalysisDetail logs={logs} />
    </section>}
  </>
}
