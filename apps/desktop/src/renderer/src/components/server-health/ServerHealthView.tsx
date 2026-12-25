import { useEffect, useMemo, useRef } from 'react'
import { AlertCircle, AlertTriangle, Plus, Server, Sparkles, X } from 'lucide-react'
import type { ServerHealthSection } from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import { useServerHealthStore } from '../../stores/server-health.store'
import { useUiStore } from '../../stores/ui.store'
import { ServerHealthDetailSections } from './ServerHealthDetailSections'
import { ServerHealthOverviewCards } from './ServerHealthOverviewCards'
import { ServerHealthToolbar } from './ServerHealthToolbar'
import { ServerHealthTrendChart } from './ServerHealthTrendChart'

export function ServerHealthView() {
  const connections = useConnectionStore((s) => s.items)
  const loadConnections = useConnectionStore((s) => s.load)
  const requestNewConnection = useUiStore((s) => s.requestNewConnection)

  const selectedConnectionId = useServerHealthStore((s) => s.selectedConnectionId)
  const intervalMs = useServerHealthStore((s) => s.intervalMs)
  const windowMinutes = useServerHealthStore((s) => s.windowMinutes)
  const activeSection = useServerHealthStore((s) => s.activeSection)
  const trendGroup = useServerHealthStore((s) => s.trendGroup)
  const snapshot = useServerHealthStore((s) => s.snapshot)
  const history = useServerHealthStore((s) => s.history)
  const loading = useServerHealthStore((s) => s.loading)
  const error = useServerHealthStore((s) => s.error)
  const notice = useServerHealthStore((s) => s.notice)
  const pausedReason = useServerHealthStore((s) => s.pausedReason)

  const mount = useServerHealthStore((s) => s.mount)
  const unmount = useServerHealthStore((s) => s.unmount)
  const setVisible = useServerHealthStore((s) => s.setVisible)
  const selectHost = useServerHealthStore((s) => s.selectHost)
  const setIntervalMs = useServerHealthStore((s) => s.setIntervalMs)
  const setWindowMinutes = useServerHealthStore((s) => s.setWindowMinutes)
  const setActiveSection = useServerHealthStore((s) => s.setActiveSection)
  const setTrendGroup = useServerHealthStore((s) => s.setTrendGroup)
  const clearNotice = useServerHealthStore((s) => s.clearNotice)
  const cancelActive = useServerHealthStore((s) => s.cancelActive)
  const refresh = useServerHealthStore((s) => s.refresh)
  const handoffToAgent = useServerHealthStore((s) => s.handoffToAgent)
  const openCreateScheduled = useServerHealthStore((s) => s.openCreateScheduled)
  const openCreateAlert = useServerHealthStore((s) => s.openCreateAlert)

  const sshConnections = useMemo(
    () => connections.filter((item) => item.type === 'ssh'),
    [connections]
  )
  const selectedConnection = useMemo(
    () => sshConnections.find((item) => item.id === selectedConnectionId) ?? null,
    [sshConnections, selectedConnectionId]
  )

  const cpuRef = useRef<HTMLElement | null>(null)
  const gpuRef = useRef<HTMLElement | null>(null)
  const memoryRef = useRef<HTMLElement | null>(null)
  const diskRef = useRef<HTMLElement | null>(null)
  const networkRef = useRef<HTMLElement | null>(null)
  const processRef = useRef<HTMLElement | null>(null)

  const sectionRefs = useMemo(
    () => ({
      cpu: cpuRef,
      gpu: gpuRef,
      memory: memoryRef,
      disk: diskRef,
      network: networkRef,
      process: processRef
    }),
    []
  )

  useEffect(() => {
    void loadConnections()
    mount()
    const onVisibility = (): void => {
      setVisible(document.visibilityState === 'visible')
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      unmount()
    }
  }, [loadConnections, mount, unmount, setVisible])

  // 当已选主机被删除或尚未选中主机时，自动回落到首个 SSH 连接
  useEffect(() => {
    if (sshConnections.length === 0) {
      if (selectedConnectionId) void selectHost('')
      return
    }
    if (!selectedConnectionId || !sshConnections.some((c) => c.id === selectedConnectionId)) {
      void selectHost(sshConnections[0].id)
    }
  }, [sshConnections, selectedConnectionId, selectHost])

  function handleDrillDown(section: ServerHealthSection): void {
    setActiveSection(section)
    requestAnimationFrame(() => {
      sectionRefs[section].current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-[1240px] space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="brand-tile h-11 w-11 rounded-2xl">
            <Server size={18} />
          </span>
          <div>
            <h1 className="text-page-title text-ink">服务器监测</h1>
            <p className="mt-0.5 text-[12px] text-muted">
              与 Agent 同源的单机只读实时状态监测（CPU / GPU / 内存 / 磁盘 / 网络 / 进程），关键服务与端口探测复用既有工具。
            </p>
          </div>
        </div>
      </header>

      <ServerHealthToolbar
        sshConnections={sshConnections}
        selectedConnection={selectedConnection}
        intervalMs={intervalMs}
        loading={loading}
        pausedReason={pausedReason}
        snapshot={snapshot}
        onSelectHost={(id) => void selectHost(id)}
        onRefresh={() => void refresh({ manual: true })}
        onCancel={cancelActive}
        onIntervalChange={setIntervalMs}
        onAskAgent={() => void handoffToAgent()}
        onCreateScheduled={() => selectedConnection && openCreateScheduled(selectedConnection)}
        onCreateAlert={() => selectedConnection && openCreateAlert(selectedConnection)}
      />

      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-2xl border border-info/25 bg-info-bg/70 px-4 py-2.5 text-[12px] text-info"
        >
          <span className="min-w-0 flex-1">{notice}</span>
          <button
            type="button"
            onClick={clearNotice}
            aria-label="关闭提示"
            className="icon-btn h-6 w-6 text-info"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-2xl border border-danger/25 bg-danger-bg px-4 py-3 text-[12px] text-danger"
        >
          <AlertCircle size={14} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{error}</span>
        </div>
      )}

      {sshConnections.length === 0 ? (
        <section className="card flex flex-col items-center justify-center px-6 py-16 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-2xl bg-panel-soft text-muted">
            <Server size={20} />
          </span>
          <p className="mt-3 text-[14px] font-semibold text-ink">还没有可监测的 SSH 主机</p>
          <p className="mt-1 max-w-md text-[12px] leading-5 text-muted">
            添加 Linux SSH 连接后即可在此查看实时状态与 30 分钟短期趋势，并与 Agent 共享同源只读证据。
          </p>
          <button
            type="button"
            onClick={requestNewConnection}
            className="btn btn-primary mt-4 h-8 px-3.5 text-[12px]"
          >
            <Plus size={13} />
            前往工作台新建连接
          </button>
        </section>
      ) : !snapshot && loading ? (
        <section className="card grid grid-cols-1 gap-3 p-5 sm:grid-cols-2 xl:grid-cols-5">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="h-32 animate-pulse rounded-2xl bg-panel-soft/80" />
          ))}
        </section>
      ) : snapshot ? (
        <>
          {snapshot.anomalies.length > 0 && (
            <section
              aria-label="异常摘要"
              className="rounded-[20px] border border-warn/30 bg-warn-bg/55 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-warn">
                  <AlertTriangle size={15} />
                  检测到 {snapshot.anomalies.length} 项关注指标
                </div>
                <button
                  type="button"
                  onClick={() => void handoffToAgent(snapshot.anomalies[0])}
                  className="btn btn-secondary h-7 px-2.5 text-[12px]"
                >
                  <Sparkles size={12} className="text-brand" />
                  交给 Agent 排查
                </button>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {snapshot.anomalies.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleDrillDown(item.section)}
                    className={`chip cursor-pointer ${
                      item.severity === 'critical' ? 'chip-danger' : 'chip-warn'
                    }`}
                    title={item.detail}
                  >
                    {item.title}
                  </button>
                ))}
              </div>
            </section>
          )}

          <ServerHealthOverviewCards
            snapshot={snapshot}
            points={history?.points ?? []}
            onDrillDown={handleDrillDown}
          />

          <ServerHealthTrendChart
            points={history?.points ?? []}
            group={trendGroup}
            windowMinutes={windowMinutes}
            summary={history?.summary}
            onGroupChange={setTrendGroup}
            onWindowChange={(m) => void setWindowMinutes(m)}
          />

          <ServerHealthDetailSections
            snapshot={snapshot}
            activeSection={activeSection}
            onSectionChange={setActiveSection}
            sectionRefs={sectionRefs}
          />
        </>
      ) : (
        <section className="card flex flex-col items-center justify-center px-6 py-14 text-center">
          <p className="text-[13px] font-medium text-ink">点击「立即刷新」采集当前主机状态</p>
          <p className="mt-1 text-[12px] text-muted">
            采集全程只读免写审批，缺失项或无 GPU 状态将如实展示。
          </p>
        </section>
      )}
    </div>
  )
}
