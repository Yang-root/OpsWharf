import {
  ArrowUpRight,
  CheckCircle2,
  Copy,
  History,
  Layers,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  ShieldCheck,
  Snowflake,
  Ticket,
  Trash2,
  Webhook,
  XCircle
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type {
  DeployHealthType,
  Environment,
  ReleaseApplication,
  ReleaseBatchInput,
  ReleaseBatchPreview,
  ReleaseBatchRecord,
  ReleaseFreezeWindow,
  ReleaseFreezeWindowInput,
  ReleasePreview,
  ReleasePromotionPreview,
  ReleasePromotionTarget,
  ReleaseRecord,
  ReleaseRollbackPreview,
  ReleaseTicket,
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
  tagPatternsText: string
  registryUrl: string
  registryUsername: string
  registryPassword: string
  registryPull: boolean
  verifyImages: boolean
  migrationNote: string
  observationEnabled: boolean
  observationWindowSec: string
  observationIntervalSec: string
  observationHttpUrl: string
  observationMaxErrorRate: string
  observationMaxLatencyMs: string
  observationKeywordsText: string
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
      webhookProd: false,
      tagPatternsText: '',
      registryUrl: '',
      registryUsername: '',
      registryPassword: '',
      registryPull: false,
      verifyImages: false,
      migrationNote: '',
      observationEnabled: false,
      observationWindowSec: '300',
      observationIntervalSec: '15',
      observationHttpUrl: '',
      observationMaxErrorRate: '5',
      observationMaxLatencyMs: '2000',
      observationKeywordsText: 'ERROR, panic, Exception, OutOfMemory'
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
    webhookProd: app.webhookProd === true,
    tagPatternsText: app.tagPatterns.join(', '),
    registryUrl: app.registry?.url ?? '',
    registryUsername: app.registry?.username ?? '',
    registryPassword: '',
    registryPull: app.registry?.pull === true,
    verifyImages: app.verifyImages === true,
    migrationNote: app.migrationNote ?? '',
    observationEnabled: app.observation?.enabled === true,
    observationWindowSec: String(app.observation?.windowSec ?? 300),
    observationIntervalSec: String(app.observation?.intervalSec ?? 15),
    observationHttpUrl: app.observation?.httpUrl ?? '',
    observationMaxErrorRate: String(app.observation?.maxErrorRatePercent ?? 5),
    observationMaxLatencyMs: String(app.observation?.maxLatencyMs ?? 2000),
    observationKeywordsText: (app.observation?.errorKeywords ?? []).join(', ')
  }
}

function splitPatterns(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function statusIcon(status: ReleaseRecord['status']) {
  if (status === 'succeeded') return <CheckCircle2 size={13} className="text-success" />
  if (status === 'failed') return <XCircle size={13} className="text-danger" />
  return <Loader2 size={13} className="animate-spin text-brand" />
}

const TICKET_STATUS_LABEL: Record<ReleaseTicket['status'], string> = {
  pending: '待审批',
  approved: '已通过',
  rejected: '已驳回',
  used: '已核销',
  expired: '已过期',
  cancelled: '已撤回'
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
  const [webhookRemote, setWebhookRemote] = useState(false)
  const [webhookHmacSecret, setWebhookHmacSecret] = useState('')
  const [webhookClearHmac, setWebhookClearHmac] = useState(false)
  const [webhookLogs, setWebhookLogs] = useState<ReleaseWebhookLogEntry[]>([])
  const [tickets, setTickets] = useState<ReleaseTicket[]>([])
  const [showTickets, setShowTickets] = useState(false)
  const [ticketApplicationId, setTicketApplicationId] = useState('')
  const [ticketImageTag, setTicketImageTag] = useState('')
  const [ticketReason, setTicketReason] = useState('')
  const [ticketValidHours, setTicketValidHours] = useState('24')
  const [ticketApprover, setTicketApprover] = useState('')
  const [selectedTicketId, setSelectedTicketId] = useState('')
  const [showBatch, setShowBatch] = useState(false)
  const [batchName, setBatchName] = useState('')
  const [batchEnv, setBatchEnv] = useState<Environment>('test')
  const [batchSelected, setBatchSelected] = useState<Record<string, boolean>>({})
  const [batchTags, setBatchTags] = useState<Record<string, string>>({})
  const [batchTickets, setBatchTickets] = useState<Record<string, string>>({})
  const [batchMode, setBatchMode] = useState<'count' | 'percent'>('count')
  const [batchCount, setBatchCount] = useState('2')
  const [batchPercent, setBatchPercent] = useState('50')
  const [batchIntervalSec, setBatchIntervalSec] = useState('30')
  const [batchStopOnFailure, setBatchStopOnFailure] = useState(true)
  const [batchPreview, setBatchPreview] = useState<ReleaseBatchPreview | null>(null)
  const [batchPlan, setBatchPlan] = useState<ReleaseBatchRecord | null>(null)
  const [batchConfirmNames, setBatchConfirmNames] = useState<Record<string, string>>({})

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
    let cancelled = false
    void window.api.releases
      .tickets()
      .then((list) => {
        if (!cancelled) setTickets(list)
      })
      .catch(() => {
        if (!cancelled) setTickets([])
      })
    return () => {
      cancelled = true
    }
  }, [selectedId, refreshTick])

  const batchPlanRunning = batchPlan?.status === 'running'
  useEffect(() => {
    if (!batchPlan || !batchPlanRunning) return
    const timer = window.setInterval(() => {
      void window.api.releases
        .batchDetail(batchPlan.id)
        .then((record) => {
          setBatchPlan(record)
          if (record.status !== 'running') setRefreshTick((value) => value + 1)
        })
        .catch(() => {})
    }, 2500)
    return () => window.clearInterval(timer)
  }, [batchPlan?.id, batchPlanRunning])

  useEffect(() => {
    setPreview(null)
    setRollback(null)
    setPromotion(null)
    setProdName('')
    setImageTag('')
    setSelectedTicketId('')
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

  const running = releases.some(
    (item) => item.status === 'running' || item.observation?.status === 'running'
  )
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
        tagPatterns: splitPatterns(draft.tagPatternsText),
        registry: draft.registryUrl.trim()
          ? {
              url: draft.registryUrl.trim(),
              username: draft.registryUsername.trim(),
              pull: draft.registryPull
            }
          : null,
        ...(draft.registryPassword ? { registryPassword: draft.registryPassword } : {}),
        verifyImages: draft.verifyImages,
        migrationNote: draft.migrationNote,
        observation: {
          enabled: draft.observationEnabled,
          windowSec: Number(draft.observationWindowSec),
          intervalSec: Number(draft.observationIntervalSec),
          httpUrl: draft.observationHttpUrl.trim(),
          maxErrorRatePercent: Number(draft.observationMaxErrorRate),
          maxLatencyMs: Number(draft.observationMaxLatencyMs),
          errorKeywords: splitPatterns(draft.observationKeywordsText)
        },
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
    const tag = imageTag.trim()
    if (!tag) {
      setError('请填写镜像 tag')
      return
    }
    const candidates = tickets.filter(
      (item) =>
        item.applicationId === selected.id && item.status === 'approved' && item.imageTag === tag
    )
    const ticket =
      candidates.find((item) => item.id === selectedTicketId) ?? candidates[0]
    if (selected.env === 'prod' && !ticket) {
      setError('生产发布需要先创建并批准与该应用、镜像 tag 匹配的审批工单')
      return
    }
    setBusy('preview')
    setError(null)
    setNotice(null)
    try {
      const result = await window.api.releases.prepare({
        applicationId: selected.id,
        imageTag: tag,
        ...(ticket ? { ticketId: ticket.id } : {})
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
    const ticket = tickets.find(
      (item) =>
        item.applicationId === target.application.id &&
        item.status === 'approved' &&
        item.imageTag === target.sourceRelease?.imageTag
    )
    if (target.application.env === 'prod' && !ticket) {
      setError('晋升到生产需要先为同名生产应用创建并批准匹配镜像 tag 的审批工单')
      return
    }
    setBusy('promote')
    setError(null)
    setNotice(null)
    try {
      const result = await window.api.releases.preparePromotion({
        sourceReleaseId: target.sourceRelease.id,
        targetApplicationId: target.application.id,
        ...(ticket ? { ticketId: ticket.id } : {})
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
      setWebhookRemote(config.remoteEnabled)
      setWebhookHmacSecret('')
      setWebhookClearHmac(false)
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
        port: Number(webhookPort),
        remoteEnabled: webhookRemote,
        ...(webhookHmacSecret ? { hmacSecret: webhookHmacSecret } : {}),
        ...(webhookClearHmac ? { clearHmacSecret: true } : {})
      })
      setWebhookConfig(config)
      setWebhookEnabled(config.enabled)
      setWebhookPort(String(config.port))
      setWebhookRemote(config.remoteEnabled)
      setWebhookHmacSecret('')
      setWebhookClearHmac(false)
      setNotice(
        config.enabled
          ? `Webhook 已启用：${config.remoteEnabled ? '0.0.0.0' : '127.0.0.1'}:${config.port}`
          : 'Webhook 已停用'
      )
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

  const refreshTickets = async (): Promise<void> => {
    setTickets(await window.api.releases.tickets())
  }

  const openTickets = async (applicationId?: string): Promise<void> => {
    setShowTickets(true)
    setError(null)
    setTicketApplicationId(applicationId ?? selected?.id ?? apps[0]?.id ?? '')
    setTicketImageTag(imageTag)
    setTicketReason('')
    setTicketValidHours('24')
    setTicketApprover('')
    setBusy('tickets')
    try {
      await refreshTickets()
    } catch (ticketError) {
      setError(toMessage(ticketError))
    } finally {
      setBusy(null)
    }
  }

  const createTicket = async (): Promise<void> => {
    setBusy('ticket-create')
    setError(null)
    try {
      const hours = Number(ticketValidHours)
      await window.api.releases.createTicket({
        applicationId: ticketApplicationId,
        imageTag: ticketImageTag.trim(),
        reason: ticketReason,
        ...(ticketApprover.trim() ? { requester: ticketApprover.trim() } : {}),
        ...(Number.isFinite(hours) ? { validHours: hours } : {})
      })
      await refreshTickets()
      setTicketReason('')
      setNotice('工单已提交，待审批')
    } catch (ticketError) {
      setError(toMessage(ticketError))
    } finally {
      setBusy(null)
    }
  }

  const decideTicket = async (
    ticket: ReleaseTicket,
    action: 'approve' | 'reject'
  ): Promise<void> => {
    if (
      !window.confirm(
        action === 'approve'
          ? `确认批准工单「${ticket.applicationName} · ${ticket.imageTag}」？`
          : `确认驳回工单「${ticket.applicationName} · ${ticket.imageTag}」？`
      )
    ) {
      return
    }
    setBusy(`ticket-${action}`)
    setError(null)
    try {
      const input = {
        ticketId: ticket.id,
        ...(ticketApprover.trim() ? { approver: ticketApprover.trim() } : {})
      }
      if (action === 'approve') await window.api.releases.approveTicket(input)
      else await window.api.releases.rejectTicket(input)
      await refreshTickets()
      setNotice(action === 'approve' ? '工单已批准' : '工单已驳回')
    } catch (ticketError) {
      setError(toMessage(ticketError))
    } finally {
      setBusy(null)
    }
  }

  const cancelTicket = async (ticket: ReleaseTicket): Promise<void> => {
    if (!window.confirm(`确认撤回工单「${ticket.applicationName} · ${ticket.imageTag}」？`)) return
    setBusy('ticket-cancel')
    setError(null)
    try {
      await window.api.releases.cancelTicket(ticket.id)
      await refreshTickets()
      setNotice('工单已撤回')
    } catch (ticketError) {
      setError(toMessage(ticketError))
    } finally {
      setBusy(null)
    }
  }

  const openBatch = (): void => {
    const env = selected?.env ?? 'test'
    setShowBatch(true)
    setError(null)
    setNotice(null)
    setBatchName(`${ENV_LABEL[env]}批量发布`)
    setBatchEnv(env)
    setBatchSelected(
      selected ? { [selected.id]: true } : {}
    )
    setBatchTags(selected ? { [selected.id]: imageTag } : {})
    setBatchTickets({})
    setBatchMode('count')
    setBatchCount('2')
    setBatchPercent('50')
    setBatchIntervalSec('30')
    setBatchStopOnFailure(true)
    setBatchPreview(null)
    setBatchPlan(null)
    setBatchConfirmNames({})
  }

  const toggleBatchApp = (app: ReleaseApplication): void => {
    setBatchSelected((current) => {
      const next = { ...current }
      if (next[app.id]) delete next[app.id]
      else next[app.id] = true
      return next
    })
    setBatchPreview(null)
  }

  const prepareBatch = async (): Promise<void> => {
    const chosen = apps.filter((item) => item.env === batchEnv && batchSelected[item.id])
    if (chosen.length === 0) {
      setError('请至少选择一个应用')
      return
    }
    const items: ReleaseBatchInput['items'] = []
    for (const app of chosen) {
      const tag = (batchTags[app.id] ?? '').trim()
      if (!tag) {
        setError(`请填写「${app.name}」的镜像 tag`)
        return
      }
      let ticketId = batchTickets[app.id] ?? ''
      if (app.env === 'prod') {
        const candidates = tickets.filter(
          (item) =>
            item.applicationId === app.id && item.status === 'approved' && item.imageTag === tag
        )
        const ticket =
          candidates.find((item) => item.id === batchTickets[app.id]) ?? candidates[0]
        if (!ticket) {
          setError(`生产应用「${app.name}」需要先批准匹配镜像 tag 的审批工单`)
          return
        }
        ticketId = ticket.id
      }
      items.push({
        applicationId: app.id,
        imageTag: tag,
        ...(ticketId ? { ticketId } : {})
      })
    }
    setBusy('batch-preview')
    setError(null)
    try {
      const preview = await window.api.releases.prepareBatch({
        name: batchName.trim() || `${ENV_LABEL[batchEnv]}批量发布`,
        items,
        batchMode,
        batchCount: Number(batchCount),
        batchPercent: Number(batchPercent),
        intervalMs: Math.max(0, Number(batchIntervalSec)) * 1000,
        stopOnFailure: batchStopOnFailure
      })
      setBatchPreview(preview)
      setBatchConfirmNames({})
    } catch (batchError) {
      setError(toMessage(batchError))
    } finally {
      setBusy(null)
    }
  }

  const executeBatch = async (): Promise<void> => {
    if (!batchPreview) return
    for (const item of batchPreview.items) {
      if (item.env !== 'prod') continue
      if ((batchConfirmNames[item.applicationId] ?? '') !== item.connectionName) {
        setError(`生产应用「${item.applicationName}」需输入连接名确认`)
        return
      }
    }
    setBusy('batch-execute')
    setError(null)
    try {
      const record = await window.api.releases.executeBatch({
        previewId: batchPreview.previewId,
        ...(Object.keys(batchConfirmNames).length > 0
          ? { confirmedNames: batchConfirmNames }
          : {})
      })
      setBatchPreview(null)
      setBatchPlan(record)
      setNotice(`批量发布已启动：${record.items.length} 个应用，${record.batches.length} 个批次`)
      setRefreshTick((value) => value + 1)
    } catch (batchError) {
      setError(toMessage(batchError))
    } finally {
      setBusy(null)
    }
  }

  const closeBatch = (): void => {
    setShowBatch(false)
    setBatchPreview(null)
    setBatchPlan(null)
    setBatchConfirmNames({})
  }

  const activePreview: ReleasePreview | ReleaseRollbackPreview | ReleasePromotionPreview | null =
    promotion ?? rollback ?? preview
  const prodReady =
    activePreview?.env !== 'prod' || prodName === activePreview?.connectionName
  const approvedTicketsForSelected = tickets.filter(
    (item) =>
      item.applicationId === selectedId &&
      item.status === 'approved' &&
      (!imageTag.trim() || item.imageTag === imageTag.trim())
  )
  const effectiveTicketId = approvedTicketsForSelected.some(
    (item) => item.id === selectedTicketId
  )
    ? selectedTicketId
    : (approvedTicketsForSelected[0]?.id ?? '')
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
    <div className="mx-auto flex h-full max-w-[1180px] gap-4 p-6">
      <aside className="flex w-[280px] shrink-0 flex-col overflow-hidden rounded-[20px] border border-line bg-panel shadow-[var(--app-shadow-card)]">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
          <span className="brand-tile h-7 w-7 rounded-lg">
            <Rocket size={14} />
          </span>
          <span className="text-[14px] font-semibold tracking-[-0.01em] text-ink">发布中心</span>
          <span className="rounded-md bg-panel-soft px-1.5 text-[11px] font-semibold leading-5 text-muted">
            {apps.length}
          </span>
          <button
            type="button"
            onClick={() => openEditor(null)}
            className="btn btn-secondary ml-auto h-7 px-2.5 text-[12px]"
          >
            <Plus size={12} />
            新建
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          {apps.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setDraft(null)
                setSelectedId(item.id)
              }}
              className={`mb-0.5 w-full rounded-xl border px-3 py-2.5 text-left transition-all duration-200 ${
                item.id === selectedId && !draft
                  ? 'border-transparent bg-brand-soft text-ink shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--app-brand)_16%,transparent)]'
                  : 'border-transparent hover:bg-panel-soft'
              }`}
            >
              <span className="flex items-center gap-1.5 text-[13px] font-medium">
                {item.name}
                <span className="rounded-md bg-panel-soft px-1 text-[11px] font-normal text-muted">
                  {ENV_LABEL[item.env]}
                </span>
              </span>
              <span className="mt-0.5 block text-[11px] text-muted">{item.project}</span>
            </button>
          ))}
          {apps.length === 0 && <p className="p-3 text-[12px] text-muted">暂无发布应用</p>}
        </div>
        <div className="flex shrink-0 flex-col gap-1 border-t border-line p-2">
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => void openTickets()}
              disabled={busy !== null}
              className="btn btn-ghost h-7 flex-1 justify-center px-2 text-[11px]"
            >
              <Ticket size={11} />
              工单
            </button>
            <button
              type="button"
              onClick={openBatch}
              disabled={busy !== null}
              className="btn btn-ghost h-7 flex-1 justify-center px-2 text-[11px]"
            >
              <Layers size={11} />
              批量发布
            </button>
          </div>
          <div className="flex gap-1">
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
          <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4">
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
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.verifyImages}
                    onChange={(event) =>
                      setDraft((current) =>
                        current ? { ...current, verifyImages: event.target.checked } : current
                      )
                    }
                    aria-label="发布前校验镜像"
                  />
                  <span>发布前校验镜像存在与 digest，执行前再次比对</span>
                </label>
              </div>
              <span className="self-start pt-1 text-muted">制品策略</span>
              <div className="flex flex-col gap-1.5 text-[12px]">
                <input
                  value={draft.tagPatternsText}
                  onChange={(event) =>
                    setDraft((current) =>
                      current ? { ...current, tagPatternsText: event.target.value } : current
                    )
                  }
                  placeholder="tag 白名单 glob，逗号分隔，如 v*、release-?；留空不限制"
                  className="h-7 rounded border border-line bg-panel px-2"
                  aria-label="镜像 tag 白名单"
                />
                <div className="grid grid-cols-[120px_1fr_1fr] items-center gap-1.5">
                  <input
                    value={draft.registryUrl}
                    onChange={(event) =>
                      setDraft((current) =>
                        current ? { ...current, registryUrl: event.target.value } : current
                      )
                    }
                    placeholder="仓库地址（可选）"
                    className="h-7 rounded border border-line bg-panel px-2"
                    aria-label="镜像仓库地址"
                  />
                  <input
                    value={draft.registryUsername}
                    onChange={(event) =>
                      setDraft((current) =>
                        current ? { ...current, registryUsername: event.target.value } : current
                      )
                    }
                    placeholder="仓库用户名"
                    className="h-7 rounded border border-line bg-panel px-2"
                    aria-label="镜像仓库用户名"
                  />
                  <input
                    type="password"
                    value={draft.registryPassword}
                    onChange={(event) =>
                      setDraft((current) =>
                        current ? { ...current, registryPassword: event.target.value } : current
                      )
                    }
                    placeholder={
                      draft.id ? '仓库密码（留空保持已保存）' : '仓库密码（仅写入）'
                    }
                    className="h-7 rounded border border-line bg-panel px-2"
                    aria-label="镜像仓库密码"
                  />
                </div>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.registryPull}
                    onChange={(event) =>
                      setDraft((current) =>
                        current ? { ...current, registryPull: event.target.checked } : current
                      )
                    }
                    aria-label="发布前自动拉取镜像"
                  />
                  <span className="text-muted">
                    开启制品校验时，缺失镜像先从仓库登录并拉取
                    {draft.id && selected?.hasRegistrySecret ? '（已保存密码）' : ''}
                  </span>
                </label>
              </div>
              <span className="self-start pt-1 text-muted">迁移步骤</span>
              <textarea
                value={draft.migrationNote}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, migrationNote: event.target.value } : current
                  )
                }
                placeholder="登记需要人工确认的迁移/回滚步骤；留空表示无需迁移"
                className="h-16 w-full rounded border border-line bg-panel px-2 py-1 text-[12px]"
                aria-label="迁移步骤说明"
              />
              <span className="self-start pt-1 text-muted">发布后观察</span>
              <div className="flex flex-col gap-1.5 text-[12px]">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.observationEnabled}
                    onChange={(event) =>
                      setDraft((current) =>
                        current
                          ? { ...current, observationEnabled: event.target.checked }
                          : current
                      )
                    }
                    aria-label="启用发布后观察"
                  />
                  <span>发布成功后观察容器、HTTP 成功率/延迟与错误日志关键字</span>
                </label>
                {draft.observationEnabled && (
                  <>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-muted">窗口</span>
                      <input
                        value={draft.observationWindowSec}
                        onChange={(event) =>
                          setDraft((current) =>
                            current
                              ? { ...current, observationWindowSec: event.target.value }
                              : current
                          )
                        }
                        className="h-7 w-20 rounded border border-line bg-panel px-2"
                        aria-label="观察窗口秒"
                      />
                      <span className="text-muted">秒 / 间隔</span>
                      <input
                        value={draft.observationIntervalSec}
                        onChange={(event) =>
                          setDraft((current) =>
                            current
                              ? { ...current, observationIntervalSec: event.target.value }
                              : current
                          )
                        }
                        className="h-7 w-16 rounded border border-line bg-panel px-2"
                        aria-label="观察间隔秒"
                      />
                      <span className="text-muted">秒</span>
                    </div>
                    <input
                      value={draft.observationHttpUrl}
                      onChange={(event) =>
                        setDraft((current) =>
                          current
                            ? { ...current, observationHttpUrl: event.target.value }
                            : current
                        )
                      }
                      placeholder="HTTP 观察地址（留空使用健康检查 URL）"
                      className="h-7 rounded border border-line bg-panel px-2"
                      aria-label="观察 HTTP 地址"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-muted">错误率上限</span>
                      <input
                        value={draft.observationMaxErrorRate}
                        onChange={(event) =>
                          setDraft((current) =>
                            current
                              ? { ...current, observationMaxErrorRate: event.target.value }
                              : current
                          )
                        }
                        className="h-7 w-16 rounded border border-line bg-panel px-2"
                        aria-label="观察错误率上限"
                      />
                      <span className="text-muted">% / 平均延迟上限</span>
                      <input
                        value={draft.observationMaxLatencyMs}
                        onChange={(event) =>
                          setDraft((current) =>
                            current
                              ? { ...current, observationMaxLatencyMs: event.target.value }
                              : current
                          )
                        }
                        className="h-7 w-20 rounded border border-line bg-panel px-2"
                        aria-label="观察延迟上限"
                      />
                      <span className="text-muted">ms</span>
                    </div>
                    <input
                      value={draft.observationKeywordsText}
                      onChange={(event) =>
                        setDraft((current) =>
                          current
                            ? { ...current, observationKeywordsText: event.target.value }
                            : current
                        )
                      }
                      placeholder="错误日志关键字，逗号分隔"
                      className="h-7 rounded border border-line bg-panel px-2"
                      aria-label="错误日志关键字"
                    />
                  </>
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
            <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4">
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
                    {selected.tagPatterns.length > 0
                      ? ` · tag 白名单 ${selected.tagPatterns.join('、')}`
                      : ''}
                    {selected.registry
                      ? ` · 仓库 ${selected.registry.url}${selected.registry.pull ? '（自动拉取）' : ''}`
                      : ''}
                    {selected.verifyImages ? ' · 发布前校验镜像 digest' : ''}
                    {selected.observation?.enabled
                      ? ` · 发布后观察 ${Math.round(selected.observation.windowSec / 60)} 分钟`
                      : ''}
                    {selected.migrationNote ? ' · 已登记迁移步骤' : ''}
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
                {selected.env === 'prod' && (
                  <div className="flex items-center gap-1.5">
                    <select
                      value={effectiveTicketId}
                      onChange={(event) => setSelectedTicketId(event.target.value)}
                      className="h-7 max-w-[240px] rounded border border-line bg-panel px-2"
                      aria-label="审批工单"
                    >
                      <option value="">选择已通过工单</option>
                      {approvedTicketsForSelected.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.imageTag} · {item.approver || '本机用户'} ·{' '}
                          {item.expiresAt ? new Date(item.expiresAt).toLocaleString() : ''}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void openTickets(selected.id)}
                      className="btn btn-ghost h-7 px-2 text-[11px]"
                    >
                      <Ticket size={11} />
                      申请工单
                    </button>
                  </div>
                )}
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
                    {activePreview.ticketId && (
                      <>
                        <span className="text-muted">审批工单</span>
                        <span className="font-mono text-[11px]">
                          {activePreview.ticketId.slice(0, 8)}
                        </span>
                      </>
                    )}
                  </div>
                  {activePreview.artifactChecks.length > 0 && (
                    <div className="mt-2 space-y-0.5 text-[11px]">
                      {activePreview.artifactChecks.map((item) => (
                        <div key={item.image} className="flex items-center gap-2">
                          <ShieldCheck
                            size={11}
                            className={
                              item.status === 'missing' ? 'text-danger' : 'text-success'
                            }
                          />
                          <span className="break-all">{item.image}</span>
                          <span className="text-muted">{item.detail}</span>
                          {item.digest && (
                            <span className="font-mono text-muted">
                              {item.digest.slice(0, 19)}…
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {activePreview.precheck && (
                    <div className="mt-2 rounded border border-line bg-canvas/60 p-2 text-[11px]">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-ink">发布前检查</span>
                        <span
                          className={
                            activePreview.precheck.gate === 'allow'
                              ? 'rounded bg-success/10 px-1 text-success'
                              : activePreview.precheck.gate === 'stop'
                                ? 'rounded bg-danger/10 px-1 text-danger'
                                : 'rounded bg-warn/10 px-1 text-warn'
                          }
                        >
                          {activePreview.precheck.gate === 'allow'
                            ? '放行'
                            : activePreview.precheck.gate === 'stop'
                              ? '停止'
                              : '需人工判断'}
                        </span>
                        {activePreview.precheck.baseline?.latencyMs != null && (
                          <span className="text-muted">
                            HTTP 基线 {activePreview.precheck.baseline.httpStatus ?? '-'} ·{' '}
                            {activePreview.precheck.baseline.latencyMs}ms
                          </span>
                        )}
                        <span className="ml-auto text-muted">
                          {activePreview.precheck.durationMs}ms
                        </span>
                      </div>
                      <ul className="mt-1 space-y-0.5">
                        {activePreview.precheck.items.map((item) => (
                          <li key={item.id} className="flex items-start gap-1.5">
                            <span
                              className={
                                item.status === 'blocked'
                                  ? 'text-danger'
                                  : item.status === 'manual'
                                    ? 'text-warn'
                                    : item.status === 'warn'
                                      ? 'text-warn'
                                      : 'text-success'
                              }
                            >
                              {item.status === 'pass'
                                ? '通过'
                                : item.status === 'warn'
                                  ? '警告'
                                  : item.status === 'blocked'
                                    ? '停止'
                                    : '人工'}
                            </span>
                            <span className="text-muted">{item.label}</span>
                            <span className="min-w-0 break-all">{item.detail}</span>
                          </li>
                        ))}
                      </ul>
                      {activePreview.precheck.gate !== 'allow' && (
                        <p className="mt-1 text-muted">
                          {activePreview.precheck.gate === 'stop'
                            ? '存在停止项，确认发布已禁用；请先处理目标机容量或端口冲突。'
                            : '存在需人工判断项，确认后将记录检查结果并继续发布。'}
                        </p>
                      )}
                    </div>
                  )}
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
                      disabled={
                        busy !== null ||
                        !prodReady ||
                        activePreview.precheck?.gate === 'stop'
                      }
                      title={
                        activePreview.precheck?.gate === 'stop'
                          ? '发布前检查存在停止项，不能执行'
                          : undefined
                      }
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

            <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4">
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
                      {item.planId && (
                        <span className="rounded bg-brand-soft px-1 text-[11px] text-brand">
                          批次 {item.planBatchIndex ?? '-'}
                        </span>
                      )}
                      {item.ticketId && (
                        <span className="rounded bg-canvas px-1 text-[11px] text-muted">
                          工单
                        </span>
                      )}
                      {item.imageDigests.length > 0 && (
                        <span
                          className="rounded bg-success/10 px-1 text-[11px] text-success"
                          title={item.imageDigests
                            .map((digest) => `${digest.image} ${digest.digest}`)
                            .join('\n')}
                        >
                          digest
                        </span>
                      )}
                      {item.precheck && (
                        <span
                          className={
                            item.precheck.gate === 'allow'
                              ? 'rounded bg-success/10 px-1 text-[11px] text-success'
                              : item.precheck.gate === 'stop'
                                ? 'rounded bg-danger/10 px-1 text-[11px] text-danger'
                                : 'rounded bg-warn/10 px-1 text-[11px] text-warn'
                          }
                          title={item.precheck.items
                            .map((entry) => `${entry.label}：${entry.detail}`)
                            .join('\n')}
                        >
                          {item.precheck.gate === 'allow'
                            ? '检查通过'
                            : item.precheck.gate === 'stop'
                              ? '检查停止'
                              : '检查待确认'}
                        </span>
                      )}
                      {item.observation && (
                        <span
                          className={
                            item.observation.status === 'passed'
                              ? 'rounded bg-success/10 px-1 text-[11px] text-success'
                              : item.observation.status === 'failed'
                                ? 'rounded bg-danger/10 px-1 text-[11px] text-danger'
                                : item.observation.status === 'interrupted'
                                  ? 'rounded bg-warn/10 px-1 text-[11px] text-warn'
                                  : 'rounded bg-canvas px-1 text-[11px] text-muted'
                          }
                          title={item.observation.message}
                        >
                          {item.observation.status === 'passed'
                            ? '观察通过'
                            : item.observation.status === 'failed'
                              ? `观察失败${
                                  item.observation.recommendation === 'rollback'
                                    ? '·建议回滚'
                                    : '·转人工'
                                }`
                              : item.observation.status === 'interrupted'
                                ? '观察中断'
                                : '观察中'}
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
          <section className="flex flex-1 flex-col items-center justify-center rounded-[20px] border border-dashed border-line bg-panel-soft/40 px-6 py-16 text-center">
            <div className="grid h-12 w-12 place-items-center rounded-2xl tone-blue">
              <Rocket size={20} />
            </div>
            <p className="mt-3.5 text-body font-medium text-ink">还没有发布应用</p>
            <p className="mt-1 max-w-sm text-[12px] leading-5 text-muted">
              点击右上角「新建」注册名称、环境、Compose 项目与健康检查。
            </p>
          </section>
        )}
      </main>

      {showFreeze && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
          <div className="max-h-[85vh] w-[700px] overflow-auto rounded-[28px] border border-line bg-panel p-4 shadow-[var(--app-shadow-pop)]">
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
          <div className="max-h-[85vh] w-[700px] overflow-auto rounded-[28px] border border-line bg-panel p-4 shadow-[var(--app-shadow-pop)]">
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
              默认仅监听 127.0.0.1；开启远程访问后监听 0.0.0.0，且必须配置 HMAC 密钥。请求头{' '}
              `x-release-token`；配置 HMAC 后还需 `x-release-signature: sha256=...` 与
              `x-release-timestamp`（±5 分钟）。`POST /api/release/webhook` body 为{' '}
              {'{ "applicationId": "...", "imageTag": "...", "action": "deploy|rollback", "ticketId": "..." }'}；
              `GET /api/release/status?releaseId=...` 查询结果。生产应用需开启「允许 Webhook
              生产发布」，部署还需已通过工单，并仍受冻结窗口约束。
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
                <span className="text-muted">
                  {webhookRemote ? '监听 0.0.0.0（远程）' : '监听 127.0.0.1（本机）'}
                </span>
              </label>
              <span className="text-muted">端口</span>
              <input
                value={webhookPort}
                onChange={(event) => setWebhookPort(event.target.value)}
                className="h-7 w-28 rounded border border-line bg-panel px-2"
                aria-label="Webhook 端口"
              />
              <span className="text-muted">远程访问</span>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={webhookRemote}
                  onChange={(event) => setWebhookRemote(event.target.checked)}
                  aria-label="允许远程访问"
                />
                <span className="text-warn">
                  监听 0.0.0.0，必须配置 HMAC 密钥；请确认网络边界与防火墙
                </span>
              </label>
              <span className="text-muted">HMAC 密钥</span>
              <div className="flex min-w-0 items-center gap-1.5">
                <input
                  type="password"
                  value={webhookHmacSecret}
                  onChange={(event) => {
                    setWebhookHmacSecret(event.target.value)
                    setWebhookClearHmac(false)
                  }}
                  placeholder={
                    webhookConfig?.hasHmacSecret
                      ? '已配置，留空保持；输入新值可轮换'
                      : '至少 16 个字符'
                  }
                  className="h-7 min-w-0 flex-1 rounded border border-line bg-panel px-2"
                  aria-label="HMAC 密钥"
                />
                {webhookConfig?.hasHmacSecret && (
                  <label className="flex shrink-0 items-center gap-1 text-[11px] text-muted">
                    <input
                      type="checkbox"
                      checked={webhookClearHmac}
                      onChange={(event) => {
                        setWebhookClearHmac(event.target.checked)
                        if (event.target.checked) setWebhookHmacSecret('')
                      }}
                      aria-label="清除 HMAC 密钥"
                    />
                    清除
                  </label>
                )}
              </div>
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
                      <span className="w-12 shrink-0 text-muted">
                        {item.action === 'rollback' ? '回滚' : '发布'}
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

      {showTickets && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
          <div className="max-h-[85vh] w-[780px] overflow-auto rounded-[28px] border border-line bg-panel p-4 shadow-[var(--app-shadow-pop)]">
            <div className="flex items-center gap-2">
              <Ticket size={14} className="text-brand" />
              <h2 className="text-[13px] font-semibold text-ink">发布审批工单</h2>
              <button
                type="button"
                onClick={() => setShowTickets(false)}
                className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
              >
                关闭
              </button>
            </div>
            <p className="mt-1 text-[11px] text-muted">
              生产环境发布、晋升与 Webhook 部署必须关联已通过且未过期的工单；工单按应用与镜像
              tag 绑定，批准后默认 24 小时有效。回滚不消耗工单。
            </p>

            <div className="mt-3 grid grid-cols-[90px_1fr_90px_1fr] items-center gap-x-3 gap-y-2 rounded border border-line bg-canvas p-3 text-[12px]">
              <span className="text-muted">应用</span>
              <select
                value={ticketApplicationId}
                onChange={(event) => setTicketApplicationId(event.target.value)}
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="工单应用"
              >
                <option value="">请选择</option>
                {apps.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}（{ENV_LABEL[item.env]}）
                  </option>
                ))}
              </select>
              <span className="text-muted">镜像 tag</span>
              <input
                value={ticketImageTag}
                onChange={(event) => setTicketImageTag(event.target.value)}
                placeholder="必须与发布 tag 一致"
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="工单镜像 tag"
              />
              <span className="text-muted">原因</span>
              <input
                value={ticketReason}
                onChange={(event) => setTicketReason(event.target.value)}
                placeholder="如 修复订单超时缺陷"
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="工单原因"
              />
              <span className="text-muted">有效期（小时）</span>
              <input
                value={ticketValidHours}
                onChange={(event) => setTicketValidHours(event.target.value)}
                className="h-7 w-24 rounded border border-line bg-panel px-2"
                aria-label="工单有效期"
              />
              <span />
              <button
                type="button"
                onClick={() => void createTicket()}
                disabled={busy !== null}
                className="btn btn-primary h-7 w-28 px-3 text-[12px]"
              >
                {busy === 'ticket-create' ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Plus size={12} />
                )}
                提交工单
              </button>
              <span className="text-muted">审批人</span>
              <input
                value={ticketApprover}
                onChange={(event) => setTicketApprover(event.target.value)}
                placeholder="本机用户（用于批准/驳回留痕）"
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="工单审批人"
              />
            </div>

            <div className="mt-3">
              <div className="mb-1 flex items-center gap-2 text-[12px] font-medium text-ink">
                工单列表
                <span className="text-[11px] font-normal text-muted">{tickets.length}</span>
                <button
                  type="button"
                  onClick={() => void refreshTickets()}
                  disabled={busy !== null}
                  className="btn btn-ghost ml-auto h-6 px-2 text-[11px]"
                >
                  <RefreshCw size={11} />
                  刷新
                </button>
              </div>
              {tickets.length === 0 ? (
                <p className="text-[12px] text-muted">暂无工单</p>
              ) : (
                <div className="space-y-1">
                  {tickets.map((ticket) => (
                    <div
                      key={ticket.id}
                      className="flex items-center gap-2 rounded border border-line px-2 py-1.5 text-[11px]"
                    >
                      <span
                        className={`w-14 shrink-0 ${
                          ticket.status === 'approved'
                            ? 'text-success'
                            : ticket.status === 'pending'
                              ? 'text-warn'
                              : ticket.status === 'used'
                                ? 'text-brand'
                                : 'text-muted'
                        }`}
                      >
                        {TICKET_STATUS_LABEL[ticket.status]}
                      </span>
                      <span className="w-28 shrink-0 truncate">{ticket.applicationName}</span>
                      <span className="w-24 shrink-0 truncate font-mono">{ticket.imageTag}</span>
                      <span className="min-w-0 flex-1 truncate text-muted">
                        {ticket.reason || '无原因'}
                        {ticket.approver ? ` · ${ticket.approver}` : ''}
                      </span>
                      <span className="w-28 shrink-0 text-muted">
                        {ticket.expiresAt
                          ? new Date(ticket.expiresAt).toLocaleString()
                          : formatTime(ticket.createdAt)}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {ticket.status === 'pending' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void decideTicket(ticket, 'approve')}
                              disabled={busy !== null}
                              className="btn btn-ghost h-6 px-1.5 text-[11px] text-success"
                            >
                              批准
                            </button>
                            <button
                              type="button"
                              onClick={() => void decideTicket(ticket, 'reject')}
                              disabled={busy !== null}
                              className="btn btn-ghost h-6 px-1.5 text-[11px] text-danger"
                            >
                              驳回
                            </button>
                          </>
                        )}
                        {(ticket.status === 'pending' || ticket.status === 'approved') && (
                          <button
                            type="button"
                            onClick={() => void cancelTicket(ticket)}
                            disabled={busy !== null}
                            className="btn btn-ghost h-6 px-1.5 text-[11px]"
                          >
                            撤回
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showBatch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
          <div className="max-h-[85vh] w-[860px] overflow-auto rounded-[28px] border border-line bg-panel p-4 shadow-[var(--app-shadow-pop)]">
            <div className="flex items-center gap-2">
              <Layers size={14} className="text-brand" />
              <h2 className="text-[13px] font-semibold text-ink">批量/灰度发布</h2>
              <button
                type="button"
                onClick={closeBatch}
                className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
              >
                关闭
              </button>
            </div>
            <p className="mt-1 text-[11px] text-muted">
              只允许同一环境的应用；按批次顺序逐个发布，失败时默认停止后续批次。每项仍复用单应用
              预检、冻结窗口、工单、生产连接名确认与自动回滚。
            </p>

            {!batchPlan && (
              <>
                <div className="mt-3 grid grid-cols-[100px_1fr] items-start gap-x-3 gap-y-2 text-[12px]">
                  <span className="pt-1 text-muted">计划名称</span>
                  <input
                    value={batchName}
                    onChange={(event) => setBatchName(event.target.value)}
                    className="h-7 w-64 rounded border border-line bg-panel px-2"
                    aria-label="批量计划名称"
                  />
                  <span className="pt-1 text-muted">环境</span>
                  <select
                    value={batchEnv}
                    onChange={(event) => {
                      setBatchEnv(event.target.value as Environment)
                      setBatchSelected({})
                      setBatchPreview(null)
                    }}
                    className="h-7 w-32 rounded border border-line bg-panel px-2"
                    aria-label="批量环境"
                  >
                    {ENV_ORDER.map((env) => (
                      <option key={env} value={env}>
                        {ENV_LABEL[env]}
                      </option>
                    ))}
                  </select>
                  <span className="pt-1 text-muted">应用</span>
                  <div className="max-h-44 space-y-1 overflow-auto rounded border border-line bg-canvas p-2">
                    {apps.filter((item) => item.env === batchEnv).length === 0 && (
                      <p className="text-[11px] text-muted">该环境暂无发布应用</p>
                    )}
                    {apps
                      .filter((item) => item.env === batchEnv)
                      .map((item) => (
                        <div key={item.id} className="flex items-center gap-2">
                          <label className="flex w-40 shrink-0 items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={batchSelected[item.id] === true}
                              onChange={() => toggleBatchApp(item)}
                              aria-label={`选择应用 ${item.name}`}
                            />
                            <span className="truncate">{item.name}</span>
                          </label>
                          <input
                            value={batchTags[item.id] ?? ''}
                            onChange={(event) =>
                              setBatchTags((current) => ({
                                ...current,
                                [item.id]: event.target.value
                              }))
                            }
                            placeholder="镜像 tag"
                            className="h-6 w-36 rounded border border-line bg-panel px-2 text-[11px]"
                            aria-label={`${item.name} 镜像 tag`}
                          />
                          {batchEnv === 'prod' && batchSelected[item.id] && (
                            <select
                              value={batchTickets[item.id] ?? ''}
                              onChange={(event) =>
                                setBatchTickets((current) => ({
                                  ...current,
                                  [item.id]: event.target.value
                                }))
                              }
                              className="h-6 min-w-0 flex-1 rounded border border-line bg-panel px-2 text-[11px]"
                              aria-label={`${item.name} 审批工单`}
                            >
                              <option value="">选择已通过工单</option>
                              {tickets
                                .filter(
                                  (ticket) =>
                                    ticket.applicationId === item.id &&
                                    ticket.status === 'approved'
                                )
                                .map((ticket) => (
                                  <option key={ticket.id} value={ticket.id}>
                                    {ticket.imageTag}
                                  </option>
                                ))}
                            </select>
                          )}
                          {item.verifyImages && (
                            <ShieldCheck size={11} className="shrink-0 text-success" />
                          )}
                        </div>
                      ))}
                  </div>
                  <span className="pt-1 text-muted">分批方式</span>
                  <div className="flex items-center gap-2">
                    <select
                      value={batchMode}
                      onChange={(event) =>
                        setBatchMode(event.target.value === 'percent' ? 'percent' : 'count')
                      }
                      className="h-7 w-24 rounded border border-line bg-panel px-2"
                      aria-label="分批方式"
                    >
                      <option value="count">按批次</option>
                      <option value="percent">按百分比</option>
                    </select>
                    {batchMode === 'count' ? (
                      <>
                        <span className="text-muted">批次数</span>
                        <input
                          value={batchCount}
                          onChange={(event) => setBatchCount(event.target.value)}
                          className="h-7 w-16 rounded border border-line bg-panel px-2"
                          aria-label="批次数"
                        />
                      </>
                    ) : (
                      <>
                        <span className="text-muted">每批占比</span>
                        <input
                          value={batchPercent}
                          onChange={(event) => setBatchPercent(event.target.value)}
                          className="h-7 w-16 rounded border border-line bg-panel px-2"
                          aria-label="批次百分比"
                        />
                        <span className="text-muted">%</span>
                      </>
                    )}
                    <span className="ml-2 text-muted">批次间隔</span>
                    <input
                      value={batchIntervalSec}
                      onChange={(event) => setBatchIntervalSec(event.target.value)}
                      className="h-7 w-20 rounded border border-line bg-panel px-2"
                      aria-label="批次间隔秒"
                    />
                    <span className="text-muted">秒</span>
                  </div>
                  <span className="pt-1 text-muted">失败策略</span>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={batchStopOnFailure}
                      onChange={(event) => setBatchStopOnFailure(event.target.checked)}
                      aria-label="失败停止后续批次"
                    />
                    <span>失败后停止后续批次（关闭则继续执行，最终标记失败）</span>
                  </label>
                </div>

                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void prepareBatch()}
                    disabled={busy !== null}
                    className="btn btn-primary h-7 px-3 text-[12px]"
                  >
                    {busy === 'batch-preview' ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Search size={12} />
                    )}
                    预检计划
                  </button>
                  <span className="text-[11px] text-muted">
                    预检结果 60 秒内有效；执行时每项重新预检。
                  </span>
                </div>
              </>
            )}

            {batchPreview && (
              <div className="mt-3 rounded border border-brand/30 bg-brand-soft/40 p-3">
                <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
                  <Layers size={13} className="text-brand" />
                  批量预览 · {batchPreview.name}
                  <span className="text-[11px] font-normal text-muted">
                    {ENV_LABEL[batchPreview.env]} · {batchPreview.items.length} 个应用 ·{' '}
                    {batchPreview.batches.length} 个批次
                  </span>
                  <span className="ml-auto text-[11px] font-normal text-muted">
                    {new Date(batchPreview.expiresAt).toLocaleTimeString()} 过期
                  </span>
                </div>
                <div className="mt-2 space-y-1.5">
                  {batchPreview.batches.map((group) => (
                    <div key={group.index} className="rounded border border-line bg-panel px-2 py-1.5">
                      <div className="text-[11px] font-medium text-muted">批次 {group.index}</div>
                      <div className="mt-1 space-y-1">
                        {group.itemIndexes.map((index) => {
                          const item = batchPreview.items[index]
                          if (!item) return null
                          return (
                            <div key={item.applicationId} className="flex items-center gap-2 text-[12px]">
                              <span className="w-32 shrink-0 truncate">{item.applicationName}</span>
                              <span className="w-28 shrink-0 truncate font-mono">
                                {item.imageTag}
                              </span>
                              <span className="text-muted">
                                {item.connectionName} · {item.project}
                              </span>
                              {item.ticketId && (
                                <span className="rounded bg-canvas px-1 text-[11px] text-muted">
                                  工单 {item.ticketId.slice(0, 8)}
                                </span>
                              )}
                              {item.env === 'prod' && (
                                <input
                                  value={batchConfirmNames[item.applicationId] ?? ''}
                                  onChange={(event) =>
                                    setBatchConfirmNames((current) => ({
                                      ...current,
                                      [item.applicationId]: event.target.value
                                    }))
                                  }
                                  placeholder={`输入连接名 ${item.connectionName}`}
                                  className="ml-auto h-6 w-48 rounded border border-line bg-panel px-2 text-[11px]"
                                  aria-label={`${item.applicationName} 生产连接名确认`}
                                />
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void executeBatch()}
                    disabled={busy !== null}
                    className="btn btn-primary h-7 px-3 text-[12px]"
                  >
                    {busy === 'batch-execute' ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Play size={12} />
                    )}
                    确认执行
                  </button>
                  <button
                    type="button"
                    onClick={() => setBatchPreview(null)}
                    className="btn btn-ghost h-7 px-2 text-[12px]"
                  >
                    取消预览
                  </button>
                  <span className="text-[11px] text-muted">
                    批次间隔 {Math.round(batchPreview.intervalMs / 1000)} 秒
                    {batchPreview.stopOnFailure ? ' · 失败停止后续批次' : ' · 失败继续'}
                  </span>
                </div>
              </div>
            )}

            {batchPlan && (
              <div className="mt-3 rounded border border-line bg-canvas p-3">
                <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
                  {batchPlan.status === 'succeeded' ? (
                    <CheckCircle2 size={13} className="text-success" />
                  ) : batchPlan.status === 'failed' ? (
                    <XCircle size={13} className="text-danger" />
                  ) : (
                    <Loader2 size={13} className="animate-spin text-brand" />
                  )}
                  计划执行 · {batchPlan.name}
                  <span className="text-[11px] font-normal text-muted">{batchPlan.message}</span>
                  <button
                    type="button"
                    onClick={() =>
                      void window.api.releases
                        .batchDetail(batchPlan.id)
                        .then(setBatchPlan)
                        .catch((planError) => setError(toMessage(planError)))
                    }
                    className="btn btn-ghost ml-auto h-6 px-2 text-[11px]"
                  >
                    <RefreshCw size={11} />
                    刷新
                  </button>
                </div>
                <div className="mt-2 space-y-1">
                  {batchPlan.items.map((item) => (
                    <div key={item.applicationId} className="flex items-center gap-2 text-[11px]">
                      <span className="w-12 shrink-0 text-muted">批次 {item.batchIndex}</span>
                      <span className="w-32 shrink-0 truncate">{item.applicationName}</span>
                      <span className="w-24 shrink-0 truncate font-mono">{item.imageTag}</span>
                      <span
                        className={`w-14 shrink-0 ${
                          item.status === 'succeeded'
                            ? 'text-success'
                            : item.status === 'failed'
                              ? 'text-danger'
                              : 'text-muted'
                        }`}
                      >
                        {item.status === 'succeeded'
                          ? '成功'
                          : item.status === 'failed'
                            ? '失败'
                            : item.status === 'running'
                              ? '发布中'
                              : item.status === 'skipped'
                                ? '已跳过'
                                : '等待'}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-muted">
                        {item.message || '-'}
                      </span>
                      {item.releaseId && (
                        <span className="shrink-0 font-mono text-muted">
                          {item.releaseId.slice(0, 8)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
