import { useEffect, useState } from 'react'
import type { WorkerStatus, NodeEvent } from '@shared/api'
import { confirmAction } from '../../lib/feedback'

const events: Record<NodeEvent, string> = {
  started: '独立巡检已启动', stopped: '独立巡检已停止', desktop: '交还工作台',
  restarted: '异常退出后重新启动', exhausted: '重启三次后仍失败，已停止', resumed: '系统已唤醒',
  gap: '发现心跳中断，已核对计划', success: '巡检完成', failed: '巡检未全部通过，请查看运行历史',
  retry: '已重试失败的连接', alertError: '告警评估失败', drainTimeout: '等待在途巡检超时，需核对历史',
  startupError: '节点初始化失败', storageError: '无法更新本地巡检记录'
}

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
  const node = data?.independent
  async function toggleIndependent() {
    if (!node?.supported || busy) return
    if (!node.enabled && !await confirmAction({
      title: '退出工作台后继续独立巡检？',
      message: '在 Windows 当前登录期间，独立进程将使用已保存的连接执行已启用的只读巡检并记录站内告警。仅在「飞书通知」中另行授权后才向群推送。不会调用 AI、部署或自动修复。异常退出最多重启三次。可从托盘停止，或回到这里关闭。',
      confirmLabel: '启用独立巡检'
    })) return
    mark(true)
    try { set(await window.api.worker.setIndependent(!node.enabled)); fail('') }
    catch { fail('独立巡检设置未保存，请确认关闭托盘运行和登录启动，并检查本地配置。') }
    finally { mark(false) }
  }
  async function toggleLogin() {
    if (!data || busy) return
    mark(true)
    try { set(await window.api.worker.setLoginStartup(!data.loginStartup)); fail('') }
    catch { fail('无法更改登录启动，请检查 Windows 启动应用设置') }
    finally { mark(false) }
  }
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
  return <section className="mt-3 rounded-2xl bg-panel-soft/60 px-3.5 py-3 text-[12px]">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <strong className="text-ink">本机调度 · 工作台</strong>
      <span className="text-muted">{data?.heartbeat ? '最近心跳 ' + new Date(data.heartbeat).toLocaleString() : '暂无心跳'}</span>
      <label className="ml-auto flex cursor-pointer items-center gap-2"><input type="checkbox" className="checkbox" checked={!!data?.enabled} disabled={!data || busy || data.loginStartup || (node?.enabled && !data.enabled)} onChange={() => void toggle()} />关闭窗口后在托盘运行</label>
      {data?.loginStartup !== undefined && <label className="flex cursor-pointer items-center gap-2">
        <input type="checkbox" className="checkbox" checked={data.loginStartup} disabled={busy || (!data.enabled && !data.loginStartup)}
          onChange={() => void toggleLogin()} />登录 Windows 后启动托盘
      </label>}
    </div>
    {node && <div className="mt-2.5 rounded-xl bg-panel px-3 py-2.5 shadow-[var(--app-shadow-card)]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <label className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" className="checkbox" checked={node.enabled}
            disabled={!node.supported || busy || (!node.enabled && (data?.enabled || data?.loginStartup || !!node.error))}
            onChange={() => void toggleIndependent()} />退出后独立巡检
        </label>
        <span className="text-muted">{!node.supported ? '需 Windows 打包版' :
          node.enabled ? '退出后交接 · 只读巡检 · 飞书推送需另授权' :
          data?.enabled ? '需先关闭登录启动与托盘运行' : '未开启'}</span>
        <span className="ml-auto text-muted">{node.heartbeat ? '上次节点心跳 ' + new Date(node.heartbeat).toLocaleString() : '暂无独立节点心跳'}</span>
      </div>
      {node.error && <p role="alert" className="mt-1 text-danger">{node.error}</p>}
      {node.events.length > 0 && <details className="mt-1.5 text-muted">
        <summary className="cursor-pointer">节点日志 · {events[node.events[0].kind]}</summary>
        <ol className="mt-1 max-h-36 overflow-auto">{node.events.map((event, i) =>
          <li key={i} className="py-0.5"><time className="mr-3 tabular-nums">{new Date(event.at).toLocaleString()}</time>{events[event.kind]}</li>)}</ol>
      </details>}
    </div>}
    {data?.recoveryError && <p role="alert" className="mt-1 text-danger">{data.recoveryError}</p>}
    {(error || data?.error) && <p role="alert" className="mt-1 text-danger">{error || data?.error}</p>}
    {data?.gap && <details className="mt-1.5 text-muted"><summary className="cursor-pointer">上次心跳中断 · {data.gap.pending.length} 项计划需核对</summary>
      {new Date(data.gap.from).toLocaleString()} 至 {new Date(data.gap.until).toLocaleString()}。请核对运行历史。{data.gap.pending.join('、')}
    {!!data.gap.recovered?.length && <p>已启动补检 · {data.gap.recovered.join('、')}</p>}
    </details>}
  </section>
}
