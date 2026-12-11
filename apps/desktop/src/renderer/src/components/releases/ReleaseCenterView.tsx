import {
  ArrowUpRight,
  CheckCircle2,
  Copy,
  History,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  Snowflake,
  Trash2,
  Webhook,
  XCircle
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type {
  DeployHealthType,
  Environment,
  ReleaseApplication,
  ReleaseFreezeWindow,
  ReleaseFreezeWindowInput,
  ReleasePreview,
  ReleasePromotionPreview,
  ReleasePromotionTarget,
  ReleaseRecord,
  ReleaseRollbackPreview,
  ReleaseWebhookConfig,
  ReleaseWebhookLogEntry
} from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'

const ENV_LABEL: Record<Environment, string> = { local: '本地', test: '测试', prod: '生产' }
const ENV_ORDER: Environment[] = ['local', 'test', 'prod']
const WEEKDAY_LABEL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

const DEFAULT_COMPOSE = `services:
  app:
    image: nginx:\${IMAGE_TAG}
    restart: unless-stopped
    ports:
      - "8080:80"
`

interface Draft {
  id: string | null
  name: string
  description: string
  env: Environment
  connectionId: string
  project: string
  composeContent: string
  envText: string
  artifactEnvKey: string
  healthType: DeployHealthType
  healthUrl: string
  healthWindowSec: string
  healthIntervalSec: string
  autoRollback: boolean
  webhookProd: boolean
}

interface FreezeDraft {
  id: string | null
  env: Environment
  weekdays: number[]
  startTime: string
  endTime: string
  reason: string
  enabled: boolean
}

function toFreezeDraft(window: ReleaseFreezeWindow | null): FreezeDraft {
  if (!window) {
    return {
      id: null,
      env: 'prod',
      weekdays: [1, 2, 3, 4, 5],
      startTime: '02:00',
      endTime: '06:00',
      reason: '',
      enabled: true
    }
  }
  return {
    id: window.id,
    env: window.env,
    weekdays: [...window.weekdays],
    startTime: window.startTime,
    endTime: window.endTime,
    reason: window.reason,
    enabled: window.enabled
  }
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

function parseEnvText(text: string): Array<{ key: string; value: string }> {
  const items: Array<{ key: string; value: string }> = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const index = line.indexOf('=')
    const key = (index >= 0 ? line.slice(0, index) : line).trim()
    if (!key) continue
    items.push({ key, value: index >= 0 ? line.slice(index + 1) : '' })
  }
  return items
}

function toDraft(app: ReleaseApplication | null): Draft {
  if (!app) {
    return {
      id: null,
      name: '',
      description: '',
      env: 'test',
      connectionId: '',
      project: '',
      composeContent: DEFAULT_COMPOSE,
      envText: '',
      artifactEnvKey: 'IMAGE_TAG',
      healthType: 'compose',
      healthUrl: '',
      healthWindowSec: '60',
      healthIntervalSec: '3',
      autoRollback: false,
      webhookProd: false
    }
  }
  return {
    id: app.id,
    name: app.name,
    description: app.description,
    env: app.env,
    connectionId: app.connectionId,
    project: app.project,
    composeContent: app.composeContent,
    envText: app.envVars.map((item) => `${item.key}=${item.value}`).join('\n'),
    artifactEnvKey: app.artifactEnvKey,
    healthType: app.health.type,
    healthUrl: app.health.url ?? '',
    healthWindowSec: String(Math.round(app.health.windowMs / 1000)),
    healthIntervalSec: String(Math.round(app.health.intervalMs / 1000)),
    autoRollback: app.autoRollback === true,
    webhookProd: app.webhookProd === true
  }
}

function statusIcon(status: ReleaseRecord['status']) {
  if (status === 'succeeded') return <CheckCircle2 size={13} className="text-success" />
  if (status === 'failed') return <XCircle size={13} className="text-danger" />
  return <Loader2 size={13} className="animate-spin text-brand" />
}

function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString() : '-'
}

function durationText(startedAt: string, finishedAt: string | null): string {
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now()
  const ms = Math.max(0, end - new Date(startedAt).getTime())
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.round(ms / 60_000)}m`
}

export function ReleaseCenterView() {
  const connections = useConnectionStore((s) => s.items).filter((item) => item.type === 'ssh')
  const [apps, setApps] = useState<ReleaseApplication[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [releases, setReleases] = useState<ReleaseRecord[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [imageTag, setImageTag] = useState('')
  const [preview, setPreview] = useState<ReleasePreview | null>(null)
  const [rollback, setRollback] = useState<ReleaseRollbackPreview | null>(null)
  const [promotion, setPromotion] = useState<ReleasePromotionPreview | null>(null)
  const [promotionTargets, setPromotionTargets] = useState<ReleasePromotionTarget[]>([])
  const [prodName, setProdName] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [showFreeze, setShowFreeze] = useState(false)
  const [freezeWindows, setFreezeWindows] = useState<ReleaseFreezeWindow[]>([])
  const [freezeDraft, setFreezeDraft] = useState<FreezeDraft | null>(null)
  const [showWebhook, setShowWebhook] = useState(false)
  const [webhookConfig, setWebhookConfig] = useState<ReleaseWebhookConfig | null>(null)
  const [webhookEnabled, setWebhookEnabled] = useState(false)
  const [webhookPort, setWebhookPort] = useState('3210')
  const [webhookLogs, setWebhookLogs] = useState<ReleaseWebhookLogEntry[]>([])

  const selected = useMemo(
    () => apps.find((item) => item.id === selectedId) ?? null,
    [apps, selectedId]
  )
  const selectedConnection = connections.find((item) => item.id === selected?.connectionId) ?? null

  const reloadApps = async (preferredId?: string): Promise<void> => {
    const list = await window.api.releases.applications()
    setApps(list)
    setSelectedId((current) => {
      if (preferredId && list.some((item) => item.id === preferredId)) return preferredId
      if (current && list.some((item) => item.id === current)) return current
      return list[0]?.id ?? null
    })
  }

  useEffect(() => {
    void (async () => {
      try {
        await reloadApps()
      } catch (loadError) {
        setError(toMessage(loadError))
      }
    })()
  }, [])

  useEffect(() => {
    setPreview(null)
    setRollback(null)
    setPromotion(null)
    setProdName('')
    setImageTag('')
  }, [selectedId])

  useEffect(() => {
    if (!selectedId) {
      setPromotionTargets([])
      return
    }
    let cancelled = false
    void window.api.releases
      .promotionTargets(selectedId)
      .then((list) => {
        if (!cancelled) setPromotionTargets(list)
      })
      .catch(() => {
        if (!cancelled) setPromotionTargets([])
      })
    return () => {
      cancelled = true
    }
  }, [selectedId, apps])

  useEffect(() => {
    if (!selectedId) {
      setReleases([])
      return
    }
    let cancelled = false
    void window.api.releases
      .list(selectedId, 50)
      .then((list) => {
        if (!cancelled) setReleases(list)
      })
      .catch((loadError) => {
        if (!cancelled) setError(toMessage(loadError))
      })
    return () => {
      cancelled = true
    }
  }, [selectedId, refreshTick])

  const running = releases.some((item) => item.status === 'running')
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setRefreshTick((value) => value + 1), 2500)
    return () => window.clearInterval(timer)
  }, [running])

  const openEditor = (app: ReleaseApplication | null): void => {
    setError(null)
    setNotice(null)
    setPreview(null)
    setRollback(null)
    setProdName('')
    const base = toDraft(app)
    const first = connections[0]
    if (!app && first) {
      base.env = first.env
      base.connectionId = first.id
    }
    setDraft(base)
  }

  const save = async (): Promise<void> => {
    if (!draft) return
    setBusy('save')
    setError(null)
    setNotice(null)
    try {
      const windowSec = Number(draft.healthWindowSec)
      const intervalSec = Number(draft.healthIntervalSec)
      if (!Number.isFinite(windowSec) || windowSec < 10) {
        throw new Error('健康观察窗口至少 10 秒')
      }
      if (!Number.isFinite(intervalSec) || intervalSec < 1) {
        throw new Error('健康轮询间隔至少 1 秒')
      }
      const saved = await window.api.releases.saveApplication({
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name,
        description: draft.description,
        env: draft.env,
        connectionId: draft.connectionId,
        project: draft.project,
        composeContent: draft.composeContent,
        envVars: parseEnvText(draft.envText),
        artifactEnvKey: draft.artifactEnvKey,
        autoRollback: draft.autoRollback,
        webhookProd: draft.env === 'prod' ? draft.webhookProd : false,
        health:
          draft.healthType === 'http'
            ? {
                type: 'http',
                url: draft.healthUrl.trim(),
                windowMs: windowSec * 1000,
                intervalMs: intervalSec * 1000
              }
            : {
                type: 'compose',
                windowMs: windowSec * 1000,
                intervalMs: intervalSec * 1000
              }
      })
      setDraft(null)
      await reloadApps(saved.id)
      setNotice(`已保存应用「${saved.name}」`)
    } catch (saveError) {
      setError(toMessage(saveError))
    } finally {
      setBusy(null)
    }
  }

  const remove = async (app: ReleaseApplication): Promise<void> => {
    if (!window.confirm(`确认删除发布应用「${app.name}」？发布历史会保留。`)) return
    setBusy('remove')
    setError(null)
    setNotice(null)
    try {
      await window.api.releases.removeApplication(app.id)
      await reloadApps()
      setNotice('已删除应用')
    } catch (removeError) {
      setError(toMessage(removeError))
    } finally {
      setBusy(null)
    }
  }

  const prepare = async (): Promise<void> => {
    if (!selected) return
    if (!imageTag.trim()) {
      setError('请填写镜像 tag')
      return
    }
    setBusy('preview')
    setError(null)
    setNotice(null)
    try {
      const result = await window.api.releases.prepare({
        applicationId: selected.id,
        imageTag: imageTag.trim()
      })
      setPreview(result)
      setRollback(null)
      setPromotion(null)
      setProdName('')
    } catch (previewError) {
      setError(toMessage(previewError))
    } finally {
      setBusy(null)
    }
  }

  const prepareRollback = async (): Promise<void> => {
    if (!selected) return
    setBusy('rollback')
    setError(null)
    setNotice(null)
    try {
      const result = await window.api.releases.prepareRollback(selected.id)
      setRollback(result)
      setPreview(null)
      setPromotion(null)
      setProdName('')
      setImageTag(result.imageTag)
    } catch (rollbackError) {
      setError(toMessage(rollbackError))
    } finally {
      setBusy(null)
    }
  }

  const execute = async (): Promise<void> => {
    if (!preview) return
    setBusy('execute')
    setError(null)
    try {
      const record = await window.api.releases.execute({
        previewId: preview.previewId,
        ...(preview.env === 'prod' ? { confirmedName: prodName } : {})
      })
      setPreview(null)
      setProdName('')
      setNotice(
        `发布已启动：${record.applicationName} · ${record.imageTag}（部署 v${record.deployVersion}）`
      )
      setRefreshTick((value) => value + 1)
    } catch (executeError) {
      setError(toMessage(executeError))
    } finally {
      setBusy(null)
    }
  }

  const executeRollback = async (): Promise<void> => {
    if (!rollback) return
    setBusy('execute')
    setError(null)
    try {
      const record = await window.api.releases.executeRollback({
        previewId: rollback.previewId,
        ...(rollback.env === 'prod' ? { confirmedName: prodName } : {})
      })
      setRollback(null)
      setProdName('')
      setNotice(
        `回滚已启动：${record.applicationName} · ${record.imageTag}（部署 v${record.deployVersion}）`
      )
      setRefreshTick((value) => value + 1)
    } catch (rollbackError) {
      setError(toMessage(rollbackError))
    } finally {
      setBusy(null)
    }
  }

  const preparePromotionFrom = async (target: ReleasePromotionTarget): Promise<void> => {
    if (!target.sourceRelease) {
      setError('源应用还没有成功发布，无法晋升')
      return
    }
    setBusy('promote')
    setError(null)
    setNotice(null)
    try {
      const result = await window.api.releases.preparePromotion({
        sourceReleaseId: target.sourceRelease.id,
        targetApplicationId: target.application.id
      })
      setPromotion(result)
      setPreview(null)
      setRollback(null)
      setProdName('')
      setImageTag(result.imageTag)
    } catch (promotionError) {
      setError(toMessage(promotionError))
    } finally {
      setBusy(null)
    }
  }

  const executePromotion = async (): Promise<void> => {
    if (!promotion) return
    setBusy('execute')
    setError(null)
    try {
      const record = await window.api.releases.execute({
        previewId: promotion.previewId,
        ...(promotion.env === 'prod' ? { confirmedName: prodName } : {})
      })
      const targetApplicationId = promotion.applicationId
      setPromotion(null)
      setProdName('')
      setSelectedId(targetApplicationId)
      setNotice(
        `晋升已启动：${record.applicationName} · ${record.imageTag}（部署 v${record.deployVersion}）`
      )
      setRefreshTick((value) => value + 1)
    } catch (promotionError) {
      setError(toMessage(promotionError))
    } finally {
      setBusy(null)
    }
  }

  const openFreeze = async (): Promise<void> => {
    setShowFreeze(true)
    setFreezeDraft(null)
    setError(null)
    setBusy('freeze')
    try {
      setFreezeWindows(await window.api.releases.freezeWindows())
    } catch (freezeError) {
      setError(toMessage(freezeError))
    } finally {
      setBusy(null)
    }
  }

  const refreshFreezeWindows = async (): Promise<void> => {
    setFreezeWindows(await window.api.releases.freezeWindows())
  }

  const saveFreeze = async (): Promise<void> => {
    if (!freezeDraft) return
    setBusy('freeze-save')
    setError(null)
    try {
      const input: ReleaseFreezeWindowInput = {
        ...(freezeDraft.id ? { id: freezeDraft.id } : {}),
        env: freezeDraft.env,
        weekdays: freezeDraft.weekdays,
        startTime: freezeDraft.startTime,
        endTime: freezeDraft.endTime,
        reason: freezeDraft.reason,
        enabled: freezeDraft.enabled
      }
      await window.api.releases.saveFreezeWindow(input)
      await refreshFreezeWindows()
      setFreezeDraft(null)
      setNotice('冻结窗口已保存')
    } catch (freezeError) {
      setError(toMessage(freezeError))
    } finally {
      setBusy(null)
    }
  }

  const removeFreeze = async (target: ReleaseFreezeWindow): Promise<void> => {
    if (!window.confirm(`确认删除 ${ENV_LABEL[target.env]}环境冻结窗口？`)) return
    setBusy('freeze-delete')
    setError(null)
    try {
      await window.api.releases.removeFreezeWindow(target.id)
      await refreshFreezeWindows()
      setNotice('冻结窗口已删除')
    } catch (freezeError) {
      setError(toMessage(freezeError))
    } finally {
      setBusy(null)
    }
  }

  const toggleFreezeWeekday = (day: number): void => {
    setFreezeDraft((current) => {
      if (!current) return current
      const exists = current.weekdays.includes(day)
      return {
        ...current,
        weekdays: exists
          ? current.weekdays.filter((item) => item !== day)
          : [...current.weekdays, day].sort((a, b) => a - b)
      }
    })
  }

  const openWebhook = async (): Promise<void> => {
    setShowWebhook(true)
    setError(null)
    setBusy('webhook')
    try {
      const config = await window.api.releases.webhookConfig()
      setWebhookConfig(config)
      setWebhookEnabled(config.enabled)
      setWebhookPort(String(config.port))
      setWebhookLogs(await window.api.releases.webhookLogs(20))
    } catch (webhookError) {
      setError(toMessage(webhookError))
    } finally {
      setBusy(null)
    }
  }

  const saveWebhook = async (): Promise<void> => {
    setBusy('webhook-save')
    setError(null)
    try {
      const config = await window.api.releases.saveWebhookConfig({
        enabled: webhookEnabled,
        port: Number(webhookPort)
      })
      setWebhookConfig(config)
      setWebhookEnabled(config.enabled)
      setWebhookPort(String(config.port))
      setNotice(config.enabled ? `Webhook 已启用：127.0.0.1:${config.port}` : 'Webhook 已停用')
    } catch (webhookError) {
      setError(toMessage(webhookError))
    } finally {
      setBusy(null)
    }
  }

  const rotateWebhookToken = async (): Promise<void> => {
    if (!window.confirm('重置后旧令牌立即失效，确认继续？')) return
    setBusy('webhook-token')
    setError(null)
    try {
      const config = await window.api.releases.rotateWebhookToken()
      setWebhookConfig(config)
      setNotice('Webhook 令牌已重置')
    } catch (webhookError) {
      setError(toMessage(webhookError))
    } finally {
      setBusy(null)
    }
  }

  const copyWebhookToken = async (): Promise<void> => {
    if (!webhookConfig?.token) return
    try {
      await navigator.clipboard.writeText(webhookConfig.token)
      setNotice('令牌已复制')
    } catch {
      setError('复制失败，请手动选择令牌文本')
    }
  }

  const activePreview: ReleasePreview | ReleaseRollbackPreview | ReleasePromotionPreview | null =
    promotion ?? rollback ?? preview
  const prodReady =
    activePreview?.env !== 'prod' || prodName === activePreview?.connectionName
  const draftConnections = draft
    ? connections.filter((item) => item.env === draft.env)
    : []

  const setDraftEnv = (env: Environment): void => {
    setDraft((current) => {
      if (!current) return current
      const candidates = connections.filter((item) => item.env === env)
      const connectionId = candidates.some((item) => item.id === current.connectionId)
        ? current.connectionId
        : (candidates[0]?.id ?? '')
      return { ...current, env, connectionId }
    })
  }

  return (
    <div className="mx-auto flex h-full max-w-[1180px] gap-3 p-4">
      <aside className="flex w-[280px] shrink-0 flex-col rounded-lg border border-line bg-panel">
        <div className="flex h-10 items-center gap-2 border-b border-line px-3">
          <Rocket size={14} className="text-brand" />
          <span className="text-[12px] font-medium text-ink">发布中心</span>
          <span className="text-[12px] text-muted">{apps.length}</span>
          <button
            type="button"
            onClick={() => openEditor(null)}
            className="btn btn-secondary ml-auto h-6 px-2 text-[11px]"
          >
            <Plus size={11} />
            新建
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-1.5">
          {apps.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setDraft(null)
                setSelectedId(item.id)
              }}
              className={`mb-1 w-full rounded px-2 py-2 text-left transition-colors ${
                item.id === selectedId && !draft ? 'bg-brand-soft text-brand' : 'hover:bg-canvas'
              }`}
            >
              <span className="flex items-center gap-1.5 text-[12px] font-medium">
                {item.name}
                <span className="rounded bg-canvas px-1 text-[11px] font-normal text-muted">
                  {ENV_LABEL[item.env]}
                </span>
              </span>
              <span className="mt-0.5 block text-[11px] text-muted">{item.project}</span>
            </button>
          ))}
          {apps.length === 0 && <p className="p-3 text-[12px] text-muted">暂无发布应用</p>}
        </div>
        <div className="flex gap-1 border-t border-line p-1.5">
          <button
            type="button"
            onClick={() => void openFreeze()}
            disabled={busy !== null}
            className="btn btn-ghost h-7 flex-1 justify-center px-2 text-[11px]"
          >
            <Snowflake size={11} />
            冻结窗口
          </button>
          <button
            type="button"
            onClick={() => void openWebhook()}
            disabled={busy !== null}
            className="btn btn-ghost h-7 flex-1 justify-center px-2 text-[11px]"
          >
            <Webhook size={11} />
            CI/CD
          </button>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
        {error && (
          <p className="rounded border border-danger/20 bg-danger/10 px-3 py-2 text-[12px] text-danger">
            {error}
          </p>
        )}
        {notice && (
          <p className="rounded border border-success/20 bg-success/10 px-3 py-2 text-[12px] text-success">
            {notice}
          </p>
        )}

        {draft && (
          <section className="rounded-lg border border-line bg-panel p-4">
            <div className="flex items-center gap-2">
              <Rocket size={14} className="text-brand" />
              <h2 className="text-[13px] font-semibold text-ink">
                {draft.id ? '编辑发布应用' : '新建发布应用'}
              </h2>
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
              >
                取消
              </button>
            </div>

            <div className="mt-3 grid grid-cols-[110px_1fr] items-center gap-x-3 gap-y-2 text-[12px]">
              <span className="text-muted">名称 *</span>
              <input
                value={draft.name}
                onChange={(event) =>
                  setDraft((current) => (current ? { ...current, name: event.target.value } : current))
                }
                placeholder="如 订单服务"
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="应用名称"
              />
              <span className="text-muted">说明</span>
              <input
                value={draft.description}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, description: event.target.value } : current
                  )
                }
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="应用说明"
              />
              <span className="text-muted">环境 *</span>
              <select
                value={draft.env}
                onChange={(event) => setDraftEnv(event.target.value as Environment)}
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="应用环境"
              >
                {(['local', 'test', 'prod'] as Environment[]).map((env) => (
                  <option key={env} value={env}>
                    {ENV_LABEL[env]}
                  </option>
                ))}
              </select>
              <span className="text-muted">SSH 连接 *</span>
              <select
                value={draft.connectionId}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, connectionId: event.target.value } : current
                  )
                }
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="SSH 连接"
              >
                <option value="">请选择</option>
                {draftConnections.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}（{ENV_LABEL[item.env]}）
                  </option>
                ))}
              </select>
              <span className="text-muted">Compose 项目 *</span>
              <input
                value={draft.project}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, project: event.target.value } : current
                  )
                }
                placeholder="如 order-service"
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="Compose 项目"
              />
              <span className="text-muted">制品变量</span>
              <input
                value={draft.artifactEnvKey}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, artifactEnvKey: event.target.value } : current
                  )
                }
                placeholder="IMAGE_TAG"
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="制品环境变量名"
              />
              <span className="text-muted">环境变量</span>
              <textarea
                value={draft.envText}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, envText: event.target.value } : current
                  )
                }
                placeholder={'每行一个 KEY=VALUE；发布时自动注入制品变量'}
                className="h-20 w-full rounded border border-line bg-panel px-2 py-1 font-mono text-[12px]"
                aria-label="环境变量"
              />
              <span className="text-muted">健康检查</span>
              <div className="flex items-center gap-2">
                <select
                  value={draft.healthType}
                  onChange={(event) =>
                    setDraft((current) =>
                      current
                        ? { ...current, healthType: event.target.value as DeployHealthType }
                        : current
                    )
                  }
                  className="h-7 rounded border border-line bg-panel px-2"
                  aria-label="健康检查类型"
                >
                  <option value="compose">Compose 服务状态</option>
                  <option value="http">HTTP 探测</option>
                </select>
                {draft.healthType === 'http' && (
                  <input
                    value={draft.healthUrl}
                    onChange={(event) =>
                      setDraft((current) =>
                        current ? { ...current, healthUrl: event.target.value } : current
                      )
                    }
                    placeholder="http://127.0.0.1:8080/health"
                    className="h-7 min-w-0 flex-1 rounded border border-line bg-panel px-2"
                    aria-label="健康检查 URL"
                  />
                )}
              </div>
              <span className="text-muted">观察窗口 / 间隔</span>
              <div className="flex items-center gap-2">
                <input
                  value={draft.healthWindowSec}
                  onChange={(event) =>
                    setDraft((current) =>
                      current ? { ...current, healthWindowSec: event.target.value } : current
                    )
                  }
                  className="h-7 w-20 rounded border border-line bg-panel px-2"
                  aria-label="健康观察窗口秒"
                />
                <span className="text-muted">秒 /</span>
                <input
                  value={draft.healthIntervalSec}
                  onChange={(event) =>
                    setDraft((current) =>
                      current ? { ...current, healthIntervalSec: event.target.value } : current
                    )
                  }
                  className="h-7 w-20 rounded border border-line bg-panel px-2"
                  aria-label="健康轮询间隔秒"
                />
                <span className="text-muted">秒</span>
              </div>
              <span className="self-start pt-1 text-muted">Compose 内容 *</span>
              <textarea
                value={draft.composeContent}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, composeContent: event.target.value } : current
                  )
                }
                className="h-44 w-full rounded border border-line bg-panel px-2 py-1 font-mono text-[12px]"
                aria-label="Compose 内容"
              />
              <span className="self-start pt-1 text-muted">发布治理</span>
              <div className="flex flex-col gap-1 text-[12px]">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.autoRollback}
                    onChange={(event) =>
                      setDraft((current) =>
                        current ? { ...current, autoRollback: event.target.checked } : current
                      )
                    }
                    aria-label="失败自动回滚"
                  />
                  <span>发布失败时自动回滚到上一成功版本</span>
                </label>
                {draft.env === 'prod' && (
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={draft.webhookProd}
                      onChange={(event) =>
                        setDraft((current) =>
                          current ? { ...current, webhookProd: event.target.checked } : current
                        )
                      }
                      aria-label="允许 Webhook 生产发布"
                    />
                    <span>允许 CI/CD Webhook 触发生产发布</span>
                  </label>
                )}
              </div>
            </div>

            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void save()}
                disabled={busy !== null}
                className="btn btn-primary h-7 px-3 text-[12px]"
              >
                {busy === 'save' ? <Loader2 size={12} className="animate-spin" /> : null}
                保存应用
              </button>
              <span className="text-[11px] text-muted">
                保存时会校验连接、Compose 内容与环境变量；制品变量在发布时注入镜像 tag。
              </span>
            </div>
          </section>
        )}

        {!draft && selected && (
          <>
            <section className="rounded-lg border border-line bg-panel p-4">
              <div className="flex items-start gap-2">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                    {selected.name}
                    <span className="rounded bg-canvas px-1.5 py-0.5 text-[11px] font-normal text-muted">
                      {ENV_LABEL[selected.env]}
                    </span>
                  </h2>
                  <p className="mt-1 text-[12px] text-muted">{selected.description || '暂无说明'}</p>
                  <p className="mt-1 text-[11px] text-muted">
                    {selectedConnection?.name ?? '连接已删除'} · {selected.project} · 制品变量{' '}
                    {selected.artifactEnvKey} · 健康检查{' '}
                    {selected.health.type === 'http'
                      ? selected.health.url
                      : 'Compose 服务状态'}
                    {selected.autoRollback ? ' · 失败自动回滚' : ''}
                    {selected.webhookProd ? ' · Webhook 生产已授权' : ''}
                  </p>
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openEditor(selected)}
                    className="btn btn-secondary h-7 px-2 text-[12px]"
                  >
                    <Pencil size={12} />
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(selected)}
                    disabled={busy !== null}
                    className="btn btn-ghost h-7 px-2 text-[12px] hover:text-danger"
                  >
                    <Trash2 size={12} />
                    删除
                  </button>
                </div>
              </div>

              {promotionTargets.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded border border-line bg-canvas px-2 py-1.5 text-[12px]">
                  <ArrowUpRight size={12} className="text-brand" />
                  <span className="text-muted">晋升：</span>
                  {promotionTargets.map((target) => (
                    <button
                      key={target.application.id}
                      type="button"
                      onClick={() => void preparePromotionFrom(target)}
                      disabled={busy !== null || !target.sourceRelease}
                      className="btn btn-secondary h-6 px-2 text-[11px]"
                      title={
                        target.sourceRelease
                          ? `源发布 ${target.sourceRelease.imageTag}（部署 v${target.sourceRelease.deployVersion}）`
                          : '源应用还没有成功发布'
                      }
                    >
                      晋升到 {ENV_LABEL[target.application.env]}
                      {target.sourceRelease
                        ? ` · ${target.sourceRelease.imageTag}`
                        : '（无成功发布）'}
                    </button>
                  ))}
                  <span className="text-[11px] text-muted">
                    只允许同名应用按 本地 → 测试 → 生产 晋升，目标应用重新预检。
                  </span>
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
                <span className="text-muted">镜像 tag</span>
                <input
                  value={imageTag}
                  onChange={(event) => setImageTag(event.target.value)}
                  placeholder="如 v1.2.3 / 20261211-1"
                  className="h-7 w-56 rounded border border-line bg-panel px-2"
                  aria-label="镜像 tag"
                />
                <button
                  type="button"
                  onClick={() => void prepare()}
                  disabled={busy !== null}
                  className="btn btn-secondary h-7 px-3 text-[12px]"
                >
                  {busy === 'preview' ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Search size={12} />
                  )}
                  预检
                </button>
                <span className="text-[11px] text-muted">
                  预检会校验 Compose、端口与磁盘；结果 60 秒内一次性有效。
                </span>
              </div>

              {activePreview && (
                <div className="mt-3 rounded border border-brand/30 bg-brand-soft/40 p-3">
                  <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
                    {promotion ? (
                      <ArrowUpRight size={13} className="text-brand" />
                    ) : rollback ? (
                      <RotateCcw size={13} className="text-brand" />
                    ) : (
                      <Rocket size={13} className="text-brand" />
                    )}
                    {promotion
                      ? `晋升预览 · ${ENV_LABEL[promotion.sourceEnv]} → ${ENV_LABEL[promotion.env]}`
                      : rollback
                        ? `回滚预览 · 目标部署 v${rollback.targetDeployVersion}`
                        : '发布预览'}
                    <span className="ml-auto text-[11px] font-normal text-muted">
                      {new Date(activePreview.expiresAt).toLocaleTimeString()} 过期
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-[90px_1fr_90px_1fr] gap-x-3 gap-y-1 text-[12px]">
                    <span className="text-muted">目标</span>
                    <span>
                      {activePreview.connectionName} · {ENV_LABEL[activePreview.env]}
                    </span>
                    <span className="text-muted">部署版本</span>
                    <span>v{activePreview.deployPreview.version}</span>
                    <span className="text-muted">项目</span>
                    <span>{activePreview.project}</span>
                    <span className="text-muted">镜像 tag</span>
                    <span>{activePreview.imageTag}</span>
                    {promotion && (
                      <>
                        <span className="text-muted">晋升来源</span>
                        <span>
                          {promotion.sourceApplicationName}（
                          {ENV_LABEL[promotion.sourceEnv]}）· 发布{' '}
                          {promotion.promotionOf.slice(0, 8)}
                        </span>
                      </>
                    )}
                    <span className="text-muted">镜像</span>
                    <span className="break-all">{activePreview.images.join(', ') || '-'}</span>
                    <span className="text-muted">端口</span>
                    <span>{activePreview.ports.join(', ') || '-'}</span>
                    <span className="text-muted">变量键</span>
                    <span className="break-all">{activePreview.envKeys.join(', ') || '-'}</span>
                  </div>
                  {activePreview.warnings.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-[11px] text-warn">
                      {activePreview.warnings.map((warning) => (
                        <li key={warning}>· {warning}</li>
                      ))}
                    </ul>
                  )}
                  {activePreview.env === 'prod' && (
                    <input
                      value={prodName}
                      onChange={(event) => setProdName(event.target.value)}
                      placeholder={`生产连接需输入连接名：${activePreview.connectionName}`}
                      className="mt-2 h-7 w-full rounded border border-line bg-panel px-2 text-[12px]"
                      aria-label="生产连接名确认"
                    />
                  )}
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void (promotion
                          ? executePromotion()
                          : rollback
                            ? executeRollback()
                            : execute())
                      }
                      disabled={busy !== null || !prodReady}
                      className="btn btn-primary h-7 px-3 text-[12px]"
                    >
                      {busy === 'execute' ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : promotion ? (
                        <ArrowUpRight size={12} />
                      ) : rollback ? (
                        <RotateCcw size={12} />
                      ) : (
                        <Play size={12} />
                      )}
                      {promotion ? '确认晋升' : rollback ? '确认回滚' : '确认发布'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPreview(null)
                        setRollback(null)
                        setPromotion(null)
                        setProdName('')
                      }}
                      className="btn btn-ghost h-7 px-2 text-[12px]"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}
            </section>

            <section className="rounded-lg border border-line bg-panel p-4">
              <div className="mb-2 flex items-center gap-2">
                <History size={13} className="text-brand" />
                <span className="text-[12px] font-medium text-ink">发布历史</span>
                <span className="text-[11px] text-muted">{releases.length}</span>
                <button
                  type="button"
                  onClick={() => void prepareRollback()}
                  disabled={busy !== null}
                  className="btn btn-secondary ml-auto h-7 px-2 text-[12px]"
                >
                  {busy === 'rollback' ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <RotateCcw size={12} />
                  )}
                  回滚到上一成功版本
                </button>
              </div>
              {releases.length === 0 ? (
                <p className="text-[12px] text-muted">暂无发布记录</p>
              ) : (
                <div className="space-y-1">
                  {releases.map((item) => (
                    <div key={item.id} className="flex items-center gap-2 text-[12px]">
                      <span className="flex w-4 shrink-0 justify-center">
                        {statusIcon(item.status)}
                      </span>
                      <span className="w-24 shrink-0 truncate">{item.imageTag}</span>
                      <span className="text-muted">v{item.deployVersion}</span>
                      <span
                        className={item.status === 'failed' ? 'text-danger' : 'text-muted'}
                      >
                        {item.message}
                      </span>
                      {item.rollbackOf && (
                        <span className="rounded bg-canvas px-1 text-[11px] text-muted">回滚</span>
                      )}
                      {item.promotionOf && (
                        <span className="rounded bg-brand-soft px-1 text-[11px] text-brand">
                          晋升
                        </span>
                      )}
                      {item.autoRollback && (
                        <span className="rounded bg-warn/10 px-1 text-[11px] text-warn">
                          自动回滚
                        </span>
                      )}
                      {item.trigger === 'webhook' && (
                        <span className="rounded bg-canvas px-1 text-[11px] text-muted">
                          Webhook
                        </span>
                      )}
                      {item.trigger === 'agent' && (
                        <span className="rounded bg-canvas px-1 text-[11px] text-muted">
                          Agent
                        </span>
                      )}
                      <span className="ml-auto shrink-0 text-[11px] text-muted">
                        {formatTime(item.startedAt)} · {durationText(item.startedAt, item.finishedAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {!draft && !selected && (
          <section className="rounded-lg border border-dashed border-line bg-panel p-6 text-center text-[12px] text-muted">
            还没有发布应用。点击右上角「新建」注册名称、环境、Compose 项目与健康检查。
          </section>
        )}
      </main>

      {showFreeze && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
          <div className="max-h-[85vh] w-[700px] overflow-auto rounded-lg border border-line bg-panel p-4 shadow-xl">
            <div className="flex items-center gap-2">
              <Snowflake size={14} className="text-brand" />
              <h2 className="text-[13px] font-semibold text-ink">发布冻结窗口</h2>
              <button
                type="button"
                onClick={() => {
                  setShowFreeze(false)
                  setFreezeDraft(null)
                }}
                className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
              >
                关闭
              </button>
            </div>
            <p className="mt-1 text-[11px] text-muted">
              冻结时段内该环境的发布、回滚、晋升、自动回滚与 Webhook 都会被拒绝；开始时间晚于结束时间表示跨午夜。
            </p>

            <div className="mt-3 space-y-1">
              {freezeWindows.length === 0 && (
                <p className="text-[12px] text-muted">暂无冻结窗口</p>
              )}
              {freezeWindows.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center gap-2 rounded border border-line px-2 py-1.5 text-[12px]"
                >
                  <span
                    className={`w-10 shrink-0 ${item.enabled ? 'text-ink' : 'text-muted line-through'}`}
                  >
                    {ENV_LABEL[item.env]}
                  </span>
                  <span className="shrink-0 text-muted">
                    {item.weekdays.map((day) => WEEKDAY_LABEL[day]).join('、')}{' '}
                    {item.startTime}-{item.endTime}
                  </span>
                  <span className="truncate text-muted">{item.reason || '无说明'}</span>
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setFreezeDraft(toFreezeDraft(item))}
                      className="btn btn-ghost h-6 px-1.5 text-[11px]"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeFreeze(item)}
                      disabled={busy !== null}
                      className="btn btn-ghost h-6 px-1.5 text-[11px] hover:text-danger"
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {freezeDraft ? (
              <div className="mt-3 rounded border border-line bg-canvas p-3">
                <div className="grid grid-cols-[70px_1fr] items-center gap-x-3 gap-y-2 text-[12px]">
                  <span className="text-muted">环境</span>
                  <select
                    value={freezeDraft.env}
                    onChange={(event) =>
                      setFreezeDraft((current) =>
                        current ? { ...current, env: event.target.value as Environment } : current
                      )
                    }
                    className="h-7 w-28 rounded border border-line bg-panel px-2"
                    aria-label="冻结环境"
                  >
                    {ENV_ORDER.map((env) => (
                      <option key={env} value={env}>
                        {ENV_LABEL[env]}
                      </option>
                    ))}
                  </select>
                  <span className="text-muted">星期</span>
                  <div className="flex flex-wrap gap-1">
                    {WEEKDAY_LABEL.map((label, day) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => toggleFreezeWeekday(day)}
                        className={`h-6 rounded border px-1.5 text-[11px] ${
                          freezeDraft.weekdays.includes(day)
                            ? 'border-brand bg-brand-soft text-brand'
                            : 'border-line text-muted'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <span className="text-muted">时段</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="time"
                      value={freezeDraft.startTime}
                      onChange={(event) =>
                        setFreezeDraft((current) =>
                          current ? { ...current, startTime: event.target.value } : current
                        )
                      }
                      className="h-7 w-28 rounded border border-line bg-panel px-2"
                      aria-label="冻结开始时间"
                    />
                    <span className="text-muted">至</span>
                    <input
                      type="time"
                      value={freezeDraft.endTime}
                      onChange={(event) =>
                        setFreezeDraft((current) =>
                          current ? { ...current, endTime: event.target.value } : current
                        )
                      }
                      className="h-7 w-28 rounded border border-line bg-panel px-2"
                      aria-label="冻结结束时间"
                    />
                  </div>
                  <span className="text-muted">原因</span>
                  <input
                    value={freezeDraft.reason}
                    onChange={(event) =>
                      setFreezeDraft((current) =>
                        current ? { ...current, reason: event.target.value } : current
                      )
                    }
                    placeholder="如 双十一大促封网"
                    className="h-7 rounded border border-line bg-panel px-2"
                    aria-label="冻结原因"
                  />
                  <span className="text-muted">启用</span>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={freezeDraft.enabled}
                      onChange={(event) =>
                        setFreezeDraft((current) =>
                          current ? { ...current, enabled: event.target.checked } : current
                        )
                      }
                      aria-label="启用冻结窗口"
                    />
                    <span className="text-muted">保存后立即生效</span>
                  </label>
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void saveFreeze()}
                    disabled={busy !== null}
                    className="btn btn-primary h-7 px-3 text-[12px]"
                  >
                    {busy === 'freeze-save' ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : null}
                    保存窗口
                  </button>
                  <button
                    type="button"
                    onClick={() => setFreezeDraft(null)}
                    className="btn btn-ghost h-7 px-2 text-[12px]"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setFreezeDraft(toFreezeDraft(null))}
                className="btn btn-secondary mt-3 h-7 px-3 text-[12px]"
              >
                <Plus size={12} />
                新增冻结窗口
              </button>
            )}
          </div>
        </div>
      )}

      {showWebhook && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
          <div className="max-h-[85vh] w-[700px] overflow-auto rounded-lg border border-line bg-panel p-4 shadow-xl">
            <div className="flex items-center gap-2">
              <Webhook size={14} className="text-brand" />
              <h2 className="text-[13px] font-semibold text-ink">CI/CD Webhook</h2>
              <button
                type="button"
                onClick={() => setShowWebhook(false)}
                className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
              >
                关闭
              </button>
            </div>
            <p className="mt-1 text-[11px] text-muted">
              仅监听 127.0.0.1，`POST /api/release/webhook`，请求头 `x-release-token`；body 为{' '}
              {'{ "applicationId": "...", "imageTag": "..." }'} 或 {'{ "name": "...", "env": "...", "imageTag": "..." }'}。
              默认只允许非生产应用；生产应用需在应用编辑中开启「允许 Webhook 生产发布」，且仍受冻结窗口约束。
            </p>

            <div className="mt-3 grid grid-cols-[80px_1fr] items-center gap-x-3 gap-y-2 text-[12px]">
              <span className="text-muted">启用</span>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={webhookEnabled}
                  onChange={(event) => setWebhookEnabled(event.target.checked)}
                  aria-label="启用 Webhook"
                />
                <span className="text-muted">本地回环监听</span>
              </label>
              <span className="text-muted">端口</span>
              <input
                value={webhookPort}
                onChange={(event) => setWebhookPort(event.target.value)}
                className="h-7 w-28 rounded border border-line bg-panel px-2"
                aria-label="Webhook 端口"
              />
              <span className="text-muted">令牌</span>
              <div className="flex min-w-0 items-center gap-1.5">
                <input
                  readOnly
                  value={webhookConfig?.token ?? ''}
                  className="h-7 min-w-0 flex-1 rounded border border-line bg-canvas px-2 font-mono text-[11px]"
                  aria-label="Webhook 令牌"
                />
                <button
                  type="button"
                  onClick={() => void copyWebhookToken()}
                  className="btn btn-ghost h-7 shrink-0 px-2 text-[11px]"
                >
                  <Copy size={11} />
                  复制
                </button>
                <button
                  type="button"
                  onClick={() => void rotateWebhookToken()}
                  disabled={busy !== null}
                  className="btn btn-ghost h-7 shrink-0 px-2 text-[11px]"
                >
                  <RefreshCw size={11} />
                  重置
                </button>
              </div>
            </div>

            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void saveWebhook()}
                disabled={busy !== null}
                className="btn btn-primary h-7 px-3 text-[12px]"
              >
                {busy === 'webhook-save' ? <Loader2 size={12} className="animate-spin" /> : null}
                保存设置
              </button>
              <span className="text-[11px] text-muted">
                配置变更立即生效；应用退出时自动关闭监听。
              </span>
            </div>

            <div className="mt-4">
              <div className="mb-1 flex items-center gap-2 text-[12px] font-medium text-ink">
                最近触发
                <span className="text-[11px] font-normal text-muted">{webhookLogs.length}</span>
              </div>
              {webhookLogs.length === 0 ? (
                <p className="text-[12px] text-muted">暂无触发记录</p>
              ) : (
                <div className="space-y-1">
                  {webhookLogs.map((item, index) => (
                    <div
                      key={`${item.at}-${index}`}
                      className="flex items-center gap-2 text-[11px]"
                    >
                      <span className="w-32 shrink-0 text-muted">{formatTime(item.at)}</span>
                      <span className="w-32 shrink-0 truncate">
                        {item.applicationName}（{ENV_LABEL[item.env]}）
                      </span>
                      <span className="w-20 shrink-0 truncate">{item.imageTag}</span>
                      <span
                        className={`w-12 shrink-0 ${
                          item.result === 'success'
                            ? 'text-success'
                            : item.result === 'failed'
                              ? 'text-danger'
                              : 'text-warn'
                        }`}
                      >
                        {item.result === 'success'
                          ? '成功'
                          : item.result === 'failed'
                            ? '失败'
                            : '拒绝'}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-muted">{item.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
