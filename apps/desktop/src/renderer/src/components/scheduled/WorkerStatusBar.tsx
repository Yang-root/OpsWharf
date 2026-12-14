import { useEffect, useState } from 'react'
import type { WorkerStatus } from '@shared/api'
import { confirmAction } from '../../lib/feedback'

export function WorkerStatusBar() {
  const [data, set] = useState<WorkerStatus>()
  const [error, fail] = useState('')
  const [busy, mark] = useState(false)
  useEffect(() => {
    let disposed = false
    function refresh() {
      window.api.worker.status().then(value => {
        if (!disposed) { set(value); fail('') }
      }).catch(() => { if (!disposed) fail('无法读取调度节点状态') })
    }
    refresh()
    const interval = setInterval(refresh, 30000)
    return () => { disposed = true; clearInterval(interval) }
  }, [])
  async function toggle() {
    if (!data) return
    if (!data.enabled && !await confirmAction({
      title: '关闭窗口后继续运行？',
      message: '已启用的巡检、故障监测及发布监听将继续按原有配置运行。可从系统托盘彻底退出，休眠期间不保证执行。',
      confirmLabel: '启用后台运行'
    })) return
    mark(true)
    try { set(await window.api.worker.configure(!data.enabled)); fail('') }
    catch { fail('后台设置未保存，请检查本地配置和托盘支持') }
    finally { mark(false) }
  }
  return <section className="mt-3 rounded-lg border border-line bg-panel px-3 py-2 text-[12px]">
    <div className="flex flex-wrap items-center gap-2">
      <strong>本机调度</strong>
      <span className="text-muted">{data?.heartbeat ? '最近心跳 ' + new Date(data.heartbeat).toLocaleString() : '暂无心跳'}</span>
      <label className="ml-auto flex items-center gap-2"><input type="checkbox" checked={!!data?.enabled} disabled={!data || busy} onChange={() => void toggle()} />关闭窗口后在托盘运行</label>
    </div>
    {(error || data?.error) && <p role="alert" className="text-danger">{error || data?.error}</p>}
    {data?.gap && <details className="mt-1 text-muted"><summary>上次心跳中断 · {data.gap.pending.length} 项计划需核对</summary>
      {new Date(data.gap.from).toLocaleString()} 至 {new Date(data.gap.until).toLocaleString()}。未自动补跑，请核对运行历史。{data.gap.pending.join('、')}
    </details>}
  </section>
}
