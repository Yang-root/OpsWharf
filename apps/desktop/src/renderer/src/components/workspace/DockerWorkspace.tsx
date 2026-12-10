import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Circle,
  Clock,
  History,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Rocket,
  Server,
  ShieldAlert,
  Square,
  Terminal,
  X,
  XCircle
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { notify } from '../../lib/feedback'
import { useFaultStore } from '../../stores/fault.store'
import { useUiStore } from '../../stores/ui.store'
import type {
  DeployDetail,
  DeployEvent,
  DeployHealthType,
  DeployPreview,
  DeployStatus,
  DeployStep,
  DeploySummary,
  DockerActionPreview,
  DockerContainerAction,
  DockerContainerInfo,
  DockerHealthState,
  DockerOverview
} from '@shared/api'

interface DockerWorkspaceProps {
  connectionId: string
  connectionName: string
  active: boolean
}

type DockerSection = 'containers' | 'projects' | 'deploy' | 'history'

const LOG_TAIL_OPTIONS = [200, 500, 1000, 2000]
const MAX_UI_LOG_BYTES = 64 * 1024

const DEFAULT_COMPOSE = `services:
  web:
    image: nginx:1.27
    ports:
      - "8080:80"
`

const DEPLOY_STATUS_TEXT: Record<DeployStatus, string> = {
  running: '部署中',
  succeeded: '部署成功',
  failed: '部署失败',
  cancelled: '已取消',
  interrupted: '已中断'
}

const STEP_STATUS_TEXT: Record<DeployStep['status'], string> = {
  pending: '等待',
  running: '进行中',
  succeeded: '完成',
  failed: '失败',
  skipped: '跳过'
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

function appendCapped(current: string, chunk: string): string {
  const next = current + chunk
  return next.length > MAX_UI_LOG_BYTES ? next.slice(-MAX_UI_LOG_BYTES) : next
}

function parseEnvText(text: string): Array<{ key: string; value: string }> {
  const items: Array<{ key: string; value: string }> = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const index = line.indexOf('=')
    const key = (index >= 0 ? line.slice(0, index) : line).trim()
    const value = index >= 0 ? line.slice(index + 1) : ''
    if (!key) continue
    items.push({ key, value })
  }
  return items
}

function healthText(health: DockerHealthState): string {
  if (health === 'healthy') return '健康'
  if (health === 'unhealthy') return '异常'
  if (health === 'starting') return '启动中'
  return '无检查'
}

function healthClass(health: DockerHealthState): string {
  if (health === 'healthy') return 'text-success'
  if (health === 'unhealthy') return 'text-danger'
  if (health === 'starting') return 'text-warn'
  return 'text-muted'
}

function containerStateText(state: DockerContainerInfo['state']): string {
  if (state === 'running') return '运行中'
  if (state === 'exited') return '已退出'
  if (state === 'paused') return '已暂停'
  if (state === 'restarting') return '重启中'
  if (state === 'created') return '已创建'
  return '异常'
}

function containerStateClass(state: DockerContainerInfo['state']): string {
  if (state === 'running') return 'text-success'
  if (state === 'restarting' || state === 'paused') return 'text-warn'
  if (state === 'exited' || state === 'created') return 'text-muted'
  return 'text-danger'
}

function deployStatusClass(status: DeployStatus): string {
  if (status === 'succeeded') return 'text-success'
  if (status === 'running') return 'text-brand'
  if (status === 'cancelled' || status === 'interrupted') return 'text-warn'
  return 'text-danger'
}

function stepStatusClass(status: DeployStep['status']): string {
  if (status === 'succeeded') return 'text-success'
  if (status === 'running') return 'text-brand'
  if (status === 'failed') return 'text-danger'
  return 'text-muted'
}

function stepIcon(status: DeployStep['status']) {
  if (status === 'succeeded') return <CheckCircle2 size={12} className="text-success" />
  if (status === 'failed') return <XCircle size={12} className="text-danger" />
  if (status === 'running') return <Loader2 size={12} className="animate-spin text-brand" />
  if (status === 'skipped') return <Circle size={11} className="text-muted/40" />
  return <Circle size={11} className="text-muted/60" />
}

function upsertStep(steps: DeployStep[], step: DeployStep): DeployStep[] {
  const index = steps.findIndex((item) => item.id === step.id)
  if (index < 0) return [...steps, step]
  return steps.map((item) => (item.id === step.id ? step : item))
}

function formatTime(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function formatDuration(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return '—'
  if (value < 1000) return `${Math.round(value)} ms`
  const seconds = Math.round(value / 1000)
  if (seconds < 60) return `${seconds} 秒`
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
}

function actionText(action: DockerContainerAction): string {
  if (action === 'start') return '启动'
  if (action === 'stop') return '停止'
  return '重启'
}

export function DockerWorkspace({
  connectionId,
  connectionName,
  active
}: DockerWorkspaceProps) {
  const [section, setSection] = useState<DockerSection>('containers')
  const [overview, setOverview] = useState<DockerOverview | null>(null)
  const [overviewLoading, setOverviewLoading] = useState(false)
  const [overviewError, setOverviewError] = useState<string | null>(null)

  const [selectedContainerId, setSelectedContainerId] = useState<string | null>(null)
  const [logsOpen, setLogsOpen] = useState(false)
  const [logsTail, setLogsTail] = useState('500')
  const [logsText, setLogsText] = useState('')
  const [logsTruncated, setLogsTruncated] = useState(false)
  const [logsLoading, setLogsLoading] = useState(false)
  const [logsError, setLogsError] = useState<string | null>(null)

  const [actionPreview, setActionPreview] = useState<DockerActionPreview | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [actionProdName, setActionProdName] = useState('')

  const [project, setProject] = useState('')
  const [composeContent, setComposeContent] = useState(DEFAULT_COMPOSE)
  const [envText, setEnvText] = useState('')
  const [healthType, setHealthType] = useState<DeployHealthType>('compose')
  const [healthUrl, setHealthUrl] = useState('http://127.0.0.1/health')
  const [healthWindowSec, setHealthWindowSec] = useState('60')
  const [healthIntervalSec, setHealthIntervalSec] = useState('3')
  const [timeoutSec, setTimeoutSec] = useState('300')
  const [baseVersion, setBaseVersion] = useState<number | undefined>(undefined)
  const [deployPreview, setDeployPreview] = useState<DeployPreview | null>(null)
  const [deployBusy, setDeployBusy] = useState<'prepare' | 'execute' | null>(null)
  const [deployError, setDeployError] = useState<string | null>(null)
  const [deployNotice, setDeployNotice] = useState<string | null>(null)
  const [deployProdName, setDeployProdName] = useState('')
  const [activeDeployId, setActiveDeployId] = useState<string | null>(null)
  const [deployStatus, setDeployStatus] = useState<DeployStatus | null>(null)
  const [deploySteps, setDeploySteps] = useState<DeployStep[]>([])
  const [deployLogs, setDeployLogs] = useState('')
  const [cancelBusy, setCancelBusy] = useState(false)

  const [history, setHistory] = useState<DeploySummary[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historyDetail, setHistoryDetail] = useState<DeployDetail | null>(null)
  const [redeployBusy, setRedeployBusy] = useState(false)

  const activeDeployRef = useRef<string | null>(null)
  useEffect(() => {
    activeDeployRef.current = activeDeployId
  }, [activeDeployId])

  const selectedContainer =
    overview?.containers.find((item) => item.id === selectedContainerId) ?? null

  const refreshOverview = useCallback(async () => {
    setOverviewLoading(true)
    setOverviewError(null)
    try {
      const result = await window.api.docker.overview({ connectionId })
      setOverview(result)
      setSelectedContainerId((current) => {
        if (!current) return null
        return result.containers.some((item) => item.id === current) ? current : null
      })
    } catch (error) {
      setOverviewError(toMessage(error))
    } finally {
      setOverviewLoading(false)
    }
  }, [connectionId])

  const refreshHistory = useCallback(async () => {
    setHistoryLoading(true)
    setHistoryError(null)
    try {
      setHistory(await window.api.deploy.list({ connectionId, limit: 50 }))
    } catch (error) {
      setHistoryError(toMessage(error))
    } finally {
      setHistoryLoading(false)
    }
  }, [connectionId])

  useEffect(() => {
    if (!active) return
    void refreshOverview()
    void refreshHistory()
  }, [active, refreshOverview, refreshHistory])

  // 面板隐藏或标签切走时关闭确认弹层，避免弹层挂在 body 上残留
  useEffect(() => {
    if (active) return
    setActionPreview(null)
    setDeployPreview(null)
  }, [active])

  // 切走期间可能错过部署事件；回到面板时按 deployId 补拉一次当前状态
  useEffect(() => {
    if (!active || !activeDeployId) return
    void window.api.deploy
      .detail(activeDeployId)
      .then((detail) => {
        if (activeDeployRef.current !== detail.id) return
        setDeploySteps(detail.steps)
        setDeployStatus(detail.status)
        setDeployLogs(detail.logs)
      })
      .catch(() => {})
  }, [active, activeDeployId])

  useEffect(() => {
    if (!active) return
    const off = window.api.deploy.onEvent((event: DeployEvent) => {
      if (event.deployId !== activeDeployRef.current) return
      if (event.type === 'output') {
        setDeployLogs((current) => appendCapped(current, event.chunk ?? ''))
        return
      }
      if (event.step) setDeploySteps((current) => upsertStep(current, event.step as DeployStep))
      if (event.status) {
        setDeployStatus(event.status)
        if (event.status !== 'running') {
          setDeployNotice(`部署已结束：${DEPLOY_STATUS_TEXT[event.status]}`)
          // 终态事件在历史落盘后发出，补拉一次详情拿到最终步骤与尾部输出
          void window.api.deploy
            .detail(event.deployId)
            .then((detail) => {
              if (activeDeployRef.current !== detail.id) return
              setDeploySteps(detail.steps)
              setDeployStatus(detail.status)
              setDeployLogs(detail.logs)
              setDeployNotice(
                detail.status === 'succeeded'
                  ? '部署完成 · 健康检查通过'
                  : `部署已结束：${DEPLOY_STATUS_TEXT[detail.status]}`
              )
            })
            .catch(() => {})
          void refreshHistory()
        }
      }
    })
    return off
  }, [active, refreshHistory])

  async function loadLogs(containerId: string, tailText: string): Promise<void> {
    setLogsLoading(true)
    setLogsError(null)
    try {
      const tail = Number.parseInt(tailText, 10)
      const result = await window.api.docker.logs({ connectionId, containerId, tail })
      setLogsText(result.text)
      setLogsTruncated(result.truncated)
    } catch (error) {
      setLogsError(toMessage(error))
    } finally {
      setLogsLoading(false)
    }
  }

  function openContainer(container: DockerContainerInfo): void {
    setSelectedContainerId(container.id)
    setLogsOpen(true)
    setLogsText('')
    setLogsTruncated(false)
    void loadLogs(container.id, logsTail)
  }

  async function handlePrepareAction(
    container: DockerContainerInfo,
    action: DockerContainerAction
  ): Promise<void> {
    setActionBusy(true)
    setActionError(null)
    setActionNotice(null)
    try {
      const preview = await window.api.docker.prepareAction({
        connectionId,
        containerId: container.id,
        action
      })
      setActionPreview(preview)
      setActionProdName('')
    } catch (error) {
      setActionError(toMessage(error))
    } finally {
      setActionBusy(false)
    }
  }

  async function handleExecuteAction(): Promise<void> {
    if (!actionPreview) return
    setActionBusy(true)
    setActionError(null)
    try {
      const result = await window.api.docker.executeAction({
        previewId: actionPreview.previewId,
        ...(actionPreview.env === 'prod' ? { confirmedName: actionProdName } : {})
      })
      setActionPreview(null)
      setActionNotice(result.message)
      await refreshOverview()
      if (selectedContainerId) void loadLogs(selectedContainerId, logsTail)
    } catch (error) {
      setActionError(toMessage(error))
    } finally {
      setActionBusy(false)
    }
  }

  function useProjectForDeploy(name: string): void {
    setProject(name)
    setBaseVersion(undefined)
    setDeployPreview(null)
    setDeployNotice(`已选择项目 ${name}，请粘贴该项目的 Compose 内容`)
    setSection('deploy')
  }

  async function handlePrepareDeploy(): Promise<void> {
    setDeployBusy('prepare')
    setDeployError(null)
    setDeployNotice(null)
    try {
      const windowMs = Math.round(Number(healthWindowSec) * 1000)
      const intervalMs = Math.round(Number(healthIntervalSec) * 1000)
      const preview = await window.api.deploy.prepare({
        connectionId,
        project: project.trim(),
        composeContent,
        env: parseEnvText(envText),
        health:
          healthType === 'http'
            ? { type: 'http', url: healthUrl.trim(), windowMs, intervalMs }
            : { type: 'compose', windowMs, intervalMs },
        timeoutMs: Math.round(Number(timeoutSec) * 1000),
        ...(baseVersion ? { baseVersion } : {})
      })
      setDeployPreview(preview)
      setDeployProdName('')
    } catch (error) {
      setDeployError(toMessage(error))
    } finally {
      setDeployBusy(null)
    }
  }

  async function handleExecuteDeploy(): Promise<void> {
    if (!deployPreview) return
    setDeployBusy('execute')
    setDeployError(null)
    try {
      const result = await window.api.deploy.execute({
        previewId: deployPreview.previewId,
        ...(deployPreview.env === 'prod' ? { confirmedName: deployProdName } : {})
      })
      setDeployPreview(null)
      setActiveDeployId(result.deployId)
      activeDeployRef.current = result.deployId
      setDeployStatus('running')
      setDeploySteps([])
      setDeployLogs('')
      setDeployNotice('部署已启动，步骤和输出会实时更新')
      // running 事件可能早于 invoke 返回；补拉一次详情，避免漏掉第一步
      void window.api.deploy
        .detail(result.deployId)
        .then((detail) => {
          if (activeDeployRef.current !== detail.id) return
          setDeploySteps(detail.steps)
          setDeployStatus(detail.status)
          setDeployLogs((current) => (current ? current : detail.logs))
        })
        .catch(() => {})
      void refreshHistory()
    } catch (error) {
      setDeployError(toMessage(error))
    } finally {
      setDeployBusy(null)
    }
  }

  async function handleCancelDeploy(): Promise<void> {
    if (!activeDeployId || cancelBusy) return
    setCancelBusy(true)
    setDeployError(null)
    try {
      await window.api.deploy.cancel(activeDeployId)
      setDeployNotice('已请求取消，等待远端命令结束')
    } catch (error) {
      setDeployError(toMessage(error))
    } finally {
      setCancelBusy(false)
    }
  }

  async function loadHistoryDetail(deployId: string): Promise<void> {
    setHistoryError(null)
    try {
      const detail = await window.api.deploy.detail(deployId)
      setHistoryDetail(detail)
    } catch (error) {
      setHistoryError(toMessage(error))
    }
  }

  async function handleRedeploy(item: DeploySummary): Promise<void> {
    if (redeployBusy) return
    setRedeployBusy(true)
    setHistoryError(null)
    try {
      const content = await window.api.deploy.composeVersion({
        connectionId: item.connectionId,
        project: item.project,
        version: item.version
      })
      if (!content) throw new Error('该版本的 Compose 归档不存在或已被滚动清理')
      setProject(item.project)
      setComposeContent(content)
      setBaseVersion(item.version)
      setEnvText('')
      setDeployPreview(null)
      setDeployError(null)
      setDeployNotice(
        `已载入 ${item.project} v${item.version} 的 Compose；环境变量值不落盘，请重新填写`
      )
      setSection('deploy')
    } catch (error) {
      setHistoryError(toMessage(error))
    } finally {
      setRedeployBusy(false)
    }
  }

  async function handleStartFault(container: DockerContainerInfo): Promise<void> {
    const store = useFaultStore.getState()
    const event = await store.create({
      connectionId,
      containerId: container.id,
      source: 'manual',
      note: `从 Docker 容器 ${container.name} 发起`
    })
    if (!event) {
      notify(store.error ?? '发起故障处理失败', 'error')
      return
    }
    useUiStore.getState().setView('fault')
  }

  const overviewReady = overview !== null
  const actionProdReady =
    actionPreview?.env !== 'prod' || actionProdName === actionPreview?.connectionName
  const deployProdReady =
    deployPreview?.env !== 'prod' || deployProdName === deployPreview?.connectionName
  const deployRunning = deployStatus === 'running'

  function navButton(key: DockerSection, label: string, icon: ReactNode, count?: number) {
    return (
      <button
        key={key}
        type="button"
        onClick={() => {
          setSection(key)
          if (key === 'history') void refreshHistory()
          if (key === 'containers' || key === 'projects') void refreshOverview()
        }}
        className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors ${
          section === key ? 'bg-brand-soft text-brand' : 'text-muted hover:bg-panel-soft hover:text-ink'
        }`}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count !== undefined && <span className="text-[11px] text-muted">{count}</span>}
      </button>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <Boxes size={14} className="text-brand" />
        <span className="text-[12px] font-medium text-ink">Docker</span>
        <span className="rounded bg-panel-soft px-1.5 py-0.5 text-[11px] text-muted">
          {overview?.version ? `v${overview.version}` : overviewReady ? '版本未知' : '连接中…'}
        </span>
        {overview?.warnings?.map((warning, index) => (
          <span
            key={`${warning}-${index}`}
            className="min-w-0 truncate rounded bg-warn/10 px-1.5 py-0.5 text-[11px] text-warn"
            title={warning}
          >
            {warning}
          </span>
        ))}
        <button
          type="button"
          onClick={() => void refreshOverview()}
          disabled={overviewLoading}
          className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
        >
          {overviewLoading ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <RefreshCw size={12} />
          )}
          刷新
        </button>
      </div>

      {overviewError && (
        <p className="flex items-start gap-1 border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-[12px] text-danger">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          {overviewError}
        </p>
      )}
      {actionNotice && !actionError && (
        <p className="border-b border-success/20 bg-success/10 px-3 py-1.5 text-[12px] text-success">
          {actionNotice}
        </p>
      )}
      {actionError && (
        <p className="flex items-start gap-1 border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-[12px] text-danger">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          {actionError}
        </p>
      )}

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[196px] shrink-0 flex-col border-r border-line">
          <div className="min-h-0 flex-1 space-y-0.5 p-1.5">
            {navButton(
              'containers',
              '容器',
              <Boxes size={13} className="shrink-0" />,
              overview?.containers.length
            )}
            {navButton(
              'projects',
              'Compose 项目',
              <Layers size={13} className="shrink-0" />,
              overview?.projects.length
            )}
            {navButton('deploy', '部署向导', <Rocket size={13} className="shrink-0" />)}
            {navButton(
              'history',
              '部署历史',
              <History size={13} className="shrink-0" />,
              history.length || undefined
            )}
          </div>
          <div className="shrink-0 border-t border-line px-2.5 py-2 text-[11px] leading-5 text-muted">
            <p className="flex items-center gap-1 truncate text-ink">
              <Server size={11} className="shrink-0" />
              {connectionName}
            </p>
            <p>只读浏览 + 受控动作与部署</p>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {section === 'containers' && (
            <div className="flex min-h-0 flex-1">
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
                  <span className="text-[12px] font-medium text-ink">容器</span>
                  <span className="text-[12px] text-muted">
                    {overview?.containers.length ?? 0} 个
                  </span>
                  {overviewLoading && <span className="text-[12px] text-muted">加载中…</span>}
                </div>
                <div className="min-h-0 flex-1 overflow-auto">
                  {!overviewReady && overviewLoading && (
                    <p className="px-3 py-4 text-[12px] text-muted">正在读取容器列表…</p>
                  )}
                  {overviewReady && overview?.containers.length === 0 && (
                    <p className="px-3 py-6 text-center text-[12px] text-muted">
                      当前主机没有容器
                    </p>
                  )}
                  {overviewReady && (overview?.containers.length ?? 0) > 0 && (
                    <table className="w-full border-collapse text-[12px]">
                      <thead className="sticky top-0 z-10 bg-panel text-left text-[11px] text-muted">
                        <tr className="border-b border-line">
                          <th className="px-3 py-1.5 font-medium">名称</th>
                          <th className="px-2 py-1.5 font-medium">镜像</th>
                          <th className="px-2 py-1.5 font-medium">状态</th>
                          <th className="px-2 py-1.5 font-medium">Compose</th>
                          <th className="px-2 py-1.5 font-medium">端口</th>
                          <th className="px-2 py-1.5 font-medium">健康</th>
                          <th className="px-2 py-1.5 text-right font-medium">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {overview?.containers.map((container) => (
                          <tr
                            key={container.id}
                            onClick={() => openContainer(container)}
                            className={`cursor-pointer border-b border-line/60 align-top ${
                              container.id === selectedContainerId ? 'bg-brand-soft/60' : 'hover:bg-panel-soft'
                            }`}
                          >
                            <td className="max-w-[190px] px-3 py-1.5">
                              <span className="block truncate font-medium text-ink" title={container.name}>
                                {container.name}
                              </span>
                              <span className="font-mono text-[11px] text-muted">
                                {container.id.slice(0, 12)}
                              </span>
                            </td>
                            <td className="max-w-[210px] px-2 py-1.5">
                              <span className="block truncate font-mono text-muted" title={container.image}>
                                {container.image}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-2 py-1.5">
                              <span className={containerStateClass(container.state)}>
                                {containerStateText(container.state)}
                              </span>
                              <span className="block max-w-[160px] truncate text-[11px] text-muted" title={container.status}>
                                {container.status}
                              </span>
                            </td>
                            <td className="max-w-[130px] px-2 py-1.5">
                              {container.project ? (
                                <span className="block truncate text-muted" title={`${container.project}/${container.service}`}>
                                  {container.project}
                                  <span className="block text-[11px] text-muted/80">
                                    {container.service}
                                  </span>
                                </span>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                            <td className="max-w-[130px] px-2 py-1.5">
                              <span className="block truncate font-mono text-[11px] text-muted" title={container.ports}>
                                {container.ports || '—'}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-2 py-1.5">
                              <span className={healthClass(container.health)}>
                                {healthText(container.health)}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-2 py-1.5 text-right">
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  void handleStartFault(container)
                                }}
                                disabled={actionBusy}
                                className="btn btn-ghost h-6 px-1.5 text-[11px]"
                                title="发起故障处理"
                              >
                                <ShieldAlert size={11} />
                                故障
                              </button>
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  void handlePrepareAction(container, 'start')
                                }}
                                disabled={actionBusy || container.state === 'running'}
                                className="btn btn-ghost h-6 px-1.5 text-[11px]"
                              >
                                启动
                              </button>
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  void handlePrepareAction(container, 'stop')
                                }}
                                disabled={actionBusy || container.state !== 'running'}
                                className="btn btn-ghost h-6 px-1.5 text-[11px] hover:text-danger"
                              >
                                停止
                              </button>
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  void handlePrepareAction(container, 'restart')
                                }}
                                disabled={actionBusy}
                                className="btn btn-ghost h-6 px-1.5 text-[11px]"
                              >
                                重启
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              {logsOpen && selectedContainer && (
                <aside className="flex w-[44%] min-w-[320px] shrink-0 flex-col border-l border-line">
                  <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-line px-2">
                    <Terminal size={12} className="text-muted" />
                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
                      {selectedContainer.name}
                    </span>
                    <select
                      value={logsTail}
                      onChange={(event) => {
                        setLogsTail(event.target.value)
                        void loadLogs(selectedContainer.id, event.target.value)
                      }}
                      className="field h-6 w-[82px] text-[11px]"
                    >
                      {LOG_TAIL_OPTIONS.map((value) => (
                        <option key={value} value={String(value)}>
                          {value} 行
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void loadLogs(selectedContainer.id, logsTail)}
                      disabled={logsLoading}
                      title="刷新日志"
                      className="icon-btn h-6 w-6"
                    >
                      {logsLoading ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <RefreshCw size={11} />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLogsOpen(false)
                        setSelectedContainerId(null)
                      }}
                      title="关闭日志"
                      className="icon-btn h-6 w-6"
                    >
                      <X size={11} />
                    </button>
                  </div>
                  {logsTruncated && (
                    <p className="border-b border-warn/20 bg-warn/10 px-2 py-1 text-[11px] text-warn">
                      输出已截断，仅保留尾部内容
                    </p>
                  )}
                  {logsError && (
                    <p className="border-b border-danger/20 bg-danger/10 px-2 py-1 text-[11px] text-danger">
                      {logsError}
                    </p>
                  )}
                  <div className="min-h-0 flex-1 overflow-auto bg-panel-soft px-2 py-1.5">
                    {logsLoading && !logsText && (
                      <p className="text-[12px] text-muted">加载日志…</p>
                    )}
                    {!logsLoading && !logsError && !logsText && (
                      <p className="text-[12px] text-muted">暂无日志输出</p>
                    )}
                    {logsText && (
                      <pre className="whitespace-pre-wrap break-all font-mono text-[11px] leading-5 text-ink">
                        {logsText}
                      </pre>
                    )}
                  </div>
                </aside>
              )}
            </div>
          )}

          {section === 'projects' && (
            <div className="min-h-0 flex-1 overflow-auto p-3">
              {!overviewReady && overviewLoading && (
                <p className="text-[12px] text-muted">正在读取 Compose 项目…</p>
              )}
              {overviewReady && (overview?.projects.length ?? 0) === 0 && (
                <p className="py-8 text-center text-[12px] text-muted">
                  当前主机没有 Compose 项目
                </p>
              )}
              <div className="grid gap-2">
                {overview?.projects.map((item) => (
                  <div key={item.name} className="rounded-lg border border-line bg-panel-soft/40">
                    <div className="flex items-center gap-2 border-b border-line/70 px-3 py-1.5">
                      <Layers size={13} className="text-brand" />
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
                        {item.name}
                      </span>
                      <span className="max-w-[240px] truncate text-[11px] text-muted" title={item.status}>
                        {item.status || '—'}
                      </span>
                      <button
                        type="button"
                        onClick={() => useProjectForDeploy(item.name)}
                        className="btn btn-secondary h-6 px-2 text-[11px]"
                      >
                        <Rocket size={11} />
                        部署
                      </button>
                    </div>
                    {item.services.length === 0 ? (
                      <p className="px-3 py-2 text-[12px] text-muted">没有可读的服务信息</p>
                    ) : (
                      <table className="w-full border-collapse text-[12px]">
                        <thead className="text-left text-[11px] text-muted">
                          <tr className="border-b border-line/60">
                            <th className="px-3 py-1 font-medium">服务</th>
                            <th className="px-2 py-1 font-medium">镜像</th>
                            <th className="px-2 py-1 font-medium">状态</th>
                            <th className="px-2 py-1 font-medium">健康</th>
                          </tr>
                        </thead>
                        <tbody>
                          {item.services.map((service) => (
                            <tr key={`${item.name}-${service.name}`} className="border-b border-line/40 last:border-b-0">
                              <td className="px-3 py-1 text-ink">{service.name}</td>
                              <td className="max-w-[280px] px-2 py-1">
                                <span className="block truncate font-mono text-[11px] text-muted" title={service.image}>
                                  {service.image || '—'}
                                </span>
                              </td>
                              <td className="px-2 py-1 text-muted">{service.state || '—'}</td>
                              <td className={`px-2 py-1 ${healthClass(service.health)}`}>
                                {healthText(service.health)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'deploy' && (
            <div className="min-h-0 flex-1 overflow-auto p-3">
              <div className="rounded-lg border border-line">
                <div className="flex flex-wrap items-end gap-2 border-b border-line px-3 py-2">
                  <label className="block min-w-[180px] flex-1">
                    <span className="text-[11px] text-muted">Compose 项目名</span>
                    <input
                      value={project}
                      onChange={(event) => {
                        setProject(event.target.value)
                        setBaseVersion(undefined)
                      }}
                      spellCheck={false}
                      placeholder="例如 shop"
                      className="field mt-0.5 h-7 w-full font-mono text-[12px]"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[11px] text-muted">部署超时（秒）</span>
                    <input
                      value={timeoutSec}
                      onChange={(event) => setTimeoutSec(event.target.value)}
                      inputMode="numeric"
                      className="field mt-0.5 h-7 w-[90px] text-center font-mono text-[12px]"
                    />
                  </label>
                  {baseVersion && (
                    <span className="rounded bg-brand-soft px-2 py-1 text-[11px] text-brand">
                      基于 v{baseVersion} 重新部署
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void handlePrepareDeploy()}
                    disabled={deployBusy !== null || deployRunning}
                    className="btn btn-primary ml-auto h-7 px-2.5 text-[12px]"
                  >
                    {deployBusy === 'prepare' ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Play size={12} />
                    )}
                    预览并部署
                  </button>
                </div>

                <div className="grid gap-2 p-3 lg:grid-cols-[minmax(0,1fr)_260px]">
                  <div>
                    <span className="text-[11px] text-muted">Compose 内容（≤256 KB）</span>
                    <textarea
                      value={composeContent}
                      onChange={(event) => {
                        setComposeContent(event.target.value)
                        setBaseVersion(undefined)
                      }}
                      spellCheck={false}
                      className="field mt-0.5 h-[220px] w-full resize-none px-2 py-1.5 font-mono text-[12px] leading-5"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="block">
                      <span className="text-[11px] text-muted">环境变量（每行 KEY=VALUE）</span>
                      <textarea
                        value={envText}
                        onChange={(event) => setEnvText(event.target.value)}
                        rows={5}
                        spellCheck={false}
                        placeholder="MYSQL_ROOT_PASSWORD=..."
                        className="field mt-0.5 w-full resize-none px-2 py-1.5 font-mono text-[12px]"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block">
                        <span className="text-[11px] text-muted">健康检查</span>
                        <select
                          value={healthType}
                          onChange={(event) => setHealthType(event.target.value as DeployHealthType)}
                          className="field mt-0.5 h-7 w-full text-[12px]"
                        >
                          <option value="compose">Compose 服务</option>
                          <option value="http">HTTP 探针</option>
                        </select>
                      </label>
                      <label className="block">
                        <span className="text-[11px] text-muted">观察窗口（秒）</span>
                        <input
                          value={healthWindowSec}
                          onChange={(event) => setHealthWindowSec(event.target.value)}
                          inputMode="numeric"
                          className="field mt-0.5 h-7 w-full text-center font-mono text-[12px]"
                        />
                      </label>
                      <label className="block">
                        <span className="text-[11px] text-muted">轮询间隔（秒）</span>
                        <input
                          value={healthIntervalSec}
                          onChange={(event) => setHealthIntervalSec(event.target.value)}
                          inputMode="numeric"
                          className="field mt-0.5 h-7 w-full text-center font-mono text-[12px]"
                        />
                      </label>
                    </div>
                    {healthType === 'http' && (
                      <label className="block">
                        <span className="text-[11px] text-muted">HTTP 健康地址</span>
                        <input
                          value={healthUrl}
                          onChange={(event) => setHealthUrl(event.target.value)}
                          spellCheck={false}
                          className="field mt-0.5 h-7 w-full font-mono text-[12px]"
                        />
                      </label>
                    )}
                    <p className="text-[11px] leading-4 text-muted">
                      环境变量值不落盘；部署结束会删除远端 .env，保留 compose.yaml。
                    </p>
                  </div>
                </div>

                {deployError && (
                  <p className="flex items-start gap-1 border-t border-danger/20 bg-danger/10 px-3 py-1.5 text-[12px] text-danger">
                    <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                    {deployError}
                  </p>
                )}
                {deployNotice && !deployError && (
                  <p className="border-t border-line bg-panel-soft/40 px-3 py-1.5 text-[12px] text-brand">
                    {deployNotice}
                  </p>
                )}
              </div>

              {activeDeployId && (
                <div className="mt-3 rounded-lg border border-line">
                  <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
                    <span className="text-[12px] font-medium text-ink">当前部署</span>
                    <span className="font-mono text-[11px] text-muted">
                      {activeDeployId.slice(0, 12)}
                    </span>
                    <span className={`text-[12px] ${deployStatus ? deployStatusClass(deployStatus) : 'text-muted'}`}>
                      {deployStatus ? DEPLOY_STATUS_TEXT[deployStatus] : '等待状态'}
                    </span>
                    <span className="text-[11px] text-muted">
                      {deploySteps.length > 0 ? `${deploySteps.length} 个步骤` : '等待步骤事件'}
                    </span>
                    {deployRunning && (
                      <button
                        type="button"
                        onClick={() => void handleCancelDeploy()}
                        disabled={cancelBusy}
                        className="btn btn-ghost ml-auto h-6 px-2 text-[11px] hover:text-danger"
                      >
                        {cancelBusy ? <Loader2 size={11} className="animate-spin" /> : <Square size={10} />}
                        取消部署
                      </button>
                    )}
                  </div>

                  <div className="grid gap-0 lg:grid-cols-[320px_minmax(0,1fr)]">
                    <div className="border-b border-line p-2 lg:border-b-0 lg:border-r">
                      {deploySteps.length === 0 && (
                        <p className="px-1 py-2 text-[12px] text-muted">暂无步骤更新</p>
                      )}
                      <div className="space-y-1">
                        {deploySteps.map((step) => (
                          <div key={step.id} className="flex items-start gap-2 rounded-md px-1 py-1">
                            <span className="mt-0.5 shrink-0">{stepIcon(step.status)}</span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5 text-[12px] text-ink">
                                {step.label}
                                <span className={`text-[11px] ${stepStatusClass(step.status)}`}>
                                  {STEP_STATUS_TEXT[step.status]}
                                </span>
                              </span>
                              {step.detail && (
                                <span className="block break-words text-[11px] leading-4 text-muted">
                                  {step.detail}
                                </span>
                              )}
                              {(step.startedAt || step.finishedAt) && (
                                <span className="block text-[10px] text-muted/80">
                                  {formatTime(step.startedAt)}
                                  {step.finishedAt ? ` → ${formatTime(step.finishedAt)}` : ''}
                                </span>
                              )}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="min-h-[180px] bg-panel-soft">
                      <div className="flex h-7 items-center gap-2 border-b border-line px-2">
                        <Terminal size={11} className="text-muted" />
                        <span className="text-[11px] text-muted">部署输出（尾部）</span>
                      </div>
                      <div className="h-[calc(100%-1.75rem)] max-h-[360px] overflow-auto px-2 py-1.5">
                        {!deployLogs && (
                          <p className="text-[12px] text-muted">等待命令输出…</p>
                        )}
                        {deployLogs && (
                          <pre className="whitespace-pre-wrap break-all font-mono text-[11px] leading-5 text-ink">
                            {deployLogs}
                          </pre>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {section === 'history' && (
            <div className="flex min-h-0 flex-1">
              <aside className="flex w-[290px] shrink-0 flex-col border-r border-line">
                <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-2">
                  <History size={12} className="text-muted" />
                  <span className="text-[12px] font-medium text-ink">部署历史</span>
                  {historyLoading && <Loader2 size={11} className="animate-spin text-muted" />}
                  <button
                    type="button"
                    onClick={() => void refreshHistory()}
                    disabled={historyLoading}
                    className="icon-btn ml-auto h-6 w-6"
                    title="刷新历史"
                  >
                    <RefreshCw size={11} />
                  </button>
                </div>
                {historyError && (
                  <p className="border-b border-danger/20 bg-danger/10 px-2 py-1 text-[11px] text-danger">
                    {historyError}
                  </p>
                )}
                <div className="min-h-0 flex-1 overflow-auto p-1.5">
                  {!historyLoading && history.length === 0 && (
                    <p className="px-2 py-3 text-[12px] text-muted">暂无部署记录</p>
                  )}
                  {history.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void loadHistoryDetail(item.id)}
                      className={`mb-1 flex w-full flex-col rounded-lg border px-2 py-1.5 text-left ${
                        historyDetail?.id === item.id
                          ? 'border-brand/30 bg-brand-soft'
                          : 'border-transparent hover:bg-panel-soft'
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
                          {item.project} · v{item.version}
                        </span>
                        <span className={`shrink-0 text-[11px] ${deployStatusClass(item.status)}`}>
                          {DEPLOY_STATUS_TEXT[item.status]}
                        </span>
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
                        <Clock size={10} />
                        {formatTime(item.startedAt)}
                        <span>·</span>
                        {formatDuration(item.durationMs)}
                      </span>
                      <span className="text-[11px] text-muted">
                        {item.env} · {item.origin === 'agent' ? 'Agent' : '界面'} · 健康
                        {item.healthStatus === 'passed'
                          ? '通过'
                          : item.healthStatus === 'failed'
                            ? '失败'
                            : '未检查'}
                      </span>
                    </button>
                  ))}
                </div>
              </aside>

              <div className="flex min-w-0 flex-1 flex-col">
                {!historyDetail ? (
                  <div className="grid flex-1 place-items-center px-4 text-center text-[12px] text-muted">
                    选择左侧记录查看步骤与输出
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
                      <span className="text-[12px] font-medium text-ink">
                        {historyDetail.project} · v{historyDetail.version}
                      </span>
                      <span className={`text-[12px] ${deployStatusClass(historyDetail.status)}`}>
                        {DEPLOY_STATUS_TEXT[historyDetail.status]}
                      </span>
                      <span className="text-[11px] text-muted">
                        {historyDetail.connectionName} · {historyDetail.env}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleRedeploy(historyDetail)}
                        disabled={redeployBusy}
                        className="btn btn-secondary ml-auto h-7 px-2 text-[12px]"
                      >
                        {redeployBusy ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <RotateCcw size={12} />
                        )}
                        按此版本重新部署
                      </button>
                      {historyDetail.healthStatus === 'failed' && (
                        <button
                          type="button"
                          onClick={() => {
                            useFaultStore.getState().requestCreate({
                              connectionId: historyDetail.connectionId,
                              project: historyDetail.project
                            })
                            useUiStore.getState().setView('fault')
                          }}
                          className="btn btn-secondary h-7 px-2 text-[12px]"
                        >
                          <ShieldAlert size={12} />
                          发起故障处理
                        </button>
                      )}
                    </div>
                    <div className="grid gap-0 lg:grid-cols-[300px_minmax(0,1fr)]">
                      <div className="border-b border-line p-2 lg:border-b-0 lg:border-r">
                        <dl className="mb-2 grid grid-cols-[72px_1fr] gap-x-2 gap-y-1 px-1 text-[11px]">
                          <dt className="text-muted">开始</dt>
                          <dd className="text-ink">{formatTime(historyDetail.startedAt)}</dd>
                          <dt className="text-muted">结束</dt>
                          <dd className="text-ink">{formatTime(historyDetail.finishedAt)}</dd>
                          <dt className="text-muted">耗时</dt>
                          <dd className="text-ink">{formatDuration(historyDetail.durationMs)}</dd>
                          <dt className="text-muted">健康</dt>
                          <dd
                            className={
                              historyDetail.healthStatus === 'passed'
                                ? 'text-success'
                                : historyDetail.healthStatus === 'failed'
                                  ? 'text-danger'
                                  : 'text-muted'
                            }
                          >
                            {historyDetail.healthStatus === 'passed'
                              ? '通过'
                              : historyDetail.healthStatus === 'failed'
                                ? '失败'
                                : '未检查'}
                          </dd>
                          <dt className="text-muted">哈希</dt>
                          <dd className="truncate font-mono text-ink" title={historyDetail.contentHash}>
                            {historyDetail.contentHash.slice(0, 12)}
                          </dd>
                        </dl>
                        <div className="space-y-1">
                          {historyDetail.steps.map((step) => (
                            <div key={step.id} className="flex items-start gap-2 rounded-md px-1 py-1">
                              <span className="mt-0.5 shrink-0">{stepIcon(step.status)}</span>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1.5 text-[12px] text-ink">
                                  {step.label}
                                  <span className={`text-[11px] ${stepStatusClass(step.status)}`}>
                                    {STEP_STATUS_TEXT[step.status]}
                                  </span>
                                </span>
                                {step.detail && (
                                  <span className="block break-words text-[11px] leading-4 text-muted">
                                    {step.detail}
                                  </span>
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div className="min-h-[240px] bg-panel-soft">
                        <div className="flex h-7 items-center gap-2 border-b border-line px-2">
                          <Terminal size={11} className="text-muted" />
                          <span className="text-[11px] text-muted">历史输出（尾部 32 KB）</span>
                        </div>
                        <div className="h-[calc(100%-1.75rem)] max-h-[520px] overflow-auto px-2 py-1.5">
                          {!historyDetail.logs && (
                            <p className="text-[12px] text-muted">没有保存的输出</p>
                          )}
                          {historyDetail.logs && (
                            <pre className="whitespace-pre-wrap break-all font-mono text-[11px] leading-5 text-ink">
                              {historyDetail.logs}
                            </pre>
                          )}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {actionPreview &&
        createPortal(
          <div className="dialog-backdrop">
            <div className="w-full max-w-[520px] overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]">
              <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
                <div>
                  <p className="text-[12px] font-semibold text-ink">
                    确认{actionText(actionPreview.action)}容器
                  </p>
                  <p className="mt-0.5 text-[12px] text-muted">
                    {actionPreview.connectionName} · {actionPreview.env} · 预览 60 秒内有效
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActionPreview(null)}
                  aria-label="关闭"
                  className="icon-btn -mr-1 -mt-1 h-7 w-7"
                >
                  <X size={14} />
                </button>
              </div>

              <div className="px-4 py-3">
                <dl className="grid grid-cols-[88px_1fr] gap-x-2 gap-y-1 text-[12px]">
                  <dt className="text-muted">容器</dt>
                  <dd className="truncate font-mono text-ink" title={actionPreview.containerName}>
                    {actionPreview.containerName}
                  </dd>
                  <dt className="text-muted">容器 ID</dt>
                  <dd className="truncate font-mono text-ink">{actionPreview.containerId}</dd>
                  <dt className="text-muted">动作</dt>
                  <dd className="text-ink">{actionText(actionPreview.action)}</dd>
                  <dt className="text-muted">过期时间</dt>
                  <dd className="text-ink">{formatTime(actionPreview.expiresAt)}</dd>
                </dl>

                {actionPreview.env === 'prod' && (
                  <label className="mt-3 block">
                    <span className="text-[12px] text-danger">
                      生产连接：输入连接名「{actionPreview.connectionName}」确认
                    </span>
                    <input
                      value={actionProdName}
                      onChange={(event) => setActionProdName(event.target.value)}
                      autoFocus
                      spellCheck={false}
                      className="field mt-1 h-8 w-full font-mono text-[12px]"
                    />
                  </label>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
                <button
                  type="button"
                  onClick={() => setActionPreview(null)}
                  className="btn btn-ghost h-8 px-2.5 text-[12px]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleExecuteAction()}
                  disabled={actionBusy || !actionProdReady}
                  className="btn btn-primary h-8 px-3 text-[12px]"
                >
                  {actionBusy ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                  确认执行
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {deployPreview &&
        createPortal(
          <div className="dialog-backdrop">
            <div className="flex max-h-[88vh] w-full max-w-[700px] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]">
              <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
                <div>
                  <p className="text-[12px] font-semibold text-ink">确认部署</p>
                  <p className="mt-0.5 text-[12px] text-muted">
                    {deployPreview.connectionName} · {deployPreview.env} · {deployPreview.project} v
                    {deployPreview.version}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDeployPreview(null)}
                  aria-label="关闭"
                  className="icon-btn -mr-1 -mt-1 h-7 w-7"
                >
                  <X size={14} />
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
                <dl className="grid grid-cols-[88px_1fr] gap-x-2 gap-y-1 text-[12px]">
                  <dt className="text-muted">项目</dt>
                  <dd className="font-mono text-ink">{deployPreview.project}</dd>
                  <dt className="text-muted">版本</dt>
                  <dd className="text-ink">v{deployPreview.version}</dd>
                  <dt className="text-muted">健康检查</dt>
                  <dd className="text-ink">
                    {deployPreview.health.type === 'http'
                      ? `HTTP ${deployPreview.health.url ?? ''}`
                      : 'Compose 服务状态'}
                    {' · '}
                    {Math.round(deployPreview.health.windowMs / 1000)} 秒 / 每{' '}
                    {Math.round(deployPreview.health.intervalMs / 1000)} 秒
                  </dd>
                  <dt className="text-muted">部署超时</dt>
                  <dd className="text-ink">{Math.round(deployPreview.timeoutMs / 1000)} 秒</dd>
                  <dt className="text-muted">内容哈希</dt>
                  <dd className="font-mono text-ink">{deployPreview.contentHash.slice(0, 12)}</dd>
                  <dt className="text-muted">镜像</dt>
                  <dd className="break-all font-mono text-ink">
                    {deployPreview.images.length === 0 ? '未声明' : deployPreview.images.join('  ')}
                  </dd>
                  <dt className="text-muted">端口</dt>
                  <dd className="font-mono text-ink">
                    {deployPreview.ports.length === 0 ? '未声明' : deployPreview.ports.join('  ')}
                  </dd>
                  <dt className="text-muted">环境变量</dt>
                  <dd className="break-all font-mono text-ink">
                    {deployPreview.envKeys.length === 0 ? '无' : deployPreview.envKeys.join('  ')}
                  </dd>
                </dl>

                {deployPreview.warnings.length > 0 && (
                  <div className="mt-2 rounded-lg border border-warn/30 bg-warn/10 px-2 py-1.5">
                    <p className="flex items-center gap-1 text-[12px] text-warn">
                      <AlertTriangle size={12} />
                      风险提示
                    </p>
                    <ul className="mt-0.5 list-disc pl-5 text-[11px] leading-5 text-warn">
                      {deployPreview.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <p className="mt-3 text-[12px] text-muted">Compose 全文</p>
                <pre className="mt-1 max-h-[30vh] overflow-auto rounded-lg border border-line bg-panel-soft px-2 py-1.5 font-mono text-[12px] leading-5 text-ink">
                  {deployPreview.composeContent}
                </pre>

                {deployPreview.env === 'prod' && (
                  <label className="mt-3 block">
                    <span className="text-[12px] text-danger">
                      生产连接：输入连接名「{deployPreview.connectionName}」确认
                    </span>
                    <input
                      value={deployProdName}
                      onChange={(event) => setDeployProdName(event.target.value)}
                      autoFocus
                      spellCheck={false}
                      className="field mt-1 h-8 w-full font-mono text-[12px]"
                    />
                  </label>
                )}
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-4 py-3">
                <button
                  type="button"
                  onClick={() => setDeployPreview(null)}
                  className="btn btn-ghost h-8 px-2.5 text-[12px]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleExecuteDeploy()}
                  disabled={deployBusy !== null || !deployProdReady}
                  className="btn btn-primary h-8 px-3 text-[12px]"
                >
                  {deployBusy === 'execute' ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Rocket size={12} />
                  )}
                  确认部署
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
