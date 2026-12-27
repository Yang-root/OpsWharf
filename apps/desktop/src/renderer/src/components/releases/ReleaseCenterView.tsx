import { Rocket } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type {
  Environment,
  ReleaseApplication,
  ReleaseBatchInput,
  ReleaseBatchPreview,
  ReleaseBatchRecord,
  ReleaseFreezeWindow,
  ReleaseFreezeWindowInput,
  ReleasePreview as ReleasePreviewData,
  ReleasePromotionPreview,
  ReleasePromotionTarget,
  ReleaseRecord,
  ReleaseRollbackPreview,
  ReleaseTicket,
  ReleaseWebhookConfig,
  ReleaseWebhookLogEntry
} from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import { useChangePreview } from '../deploy/ChangePreview'
import { ReleaseApplicationList } from './ReleaseApplicationList'
import { ProjectPipeline } from './ProjectPipeline'
import { ReleaseBatchPanel } from './ReleaseBatchPanel'
import { ReleaseFreezePanel, type FreezeDraft } from './ReleaseFreezePanel'
import { ReleaseHistory } from './ReleaseHistory'
import {
  ReleasePlanForm,
  parseEnvText,
  splitPatterns,
  toDraft,
  type Draft
} from './ReleasePlanForm'
import { ReleasePreview } from './ReleasePreview'
import { ReleaseTicketPanel } from './ReleaseTicketPanel'
import { ReleaseWebhookPanel } from './ReleaseWebhookPanel'
import { ENV_LABEL, toMessage } from './releaseUtils'

export function ReleaseCenterView() {
  const connections = useConnectionStore((s) => s.items).filter((item) => item.type === 'ssh')
  const [apps, setApps] = useState<ReleaseApplication[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [releases, setReleases] = useState<ReleaseRecord[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [imageTag, setImageTag] = useState('')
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
  const change = useChangePreview<
    ReleasePreviewData | ReleaseRollbackPreview | ReleasePromotionPreview
  >(
    [selectedId, selected?.updatedAt, selectedConnection?.updatedAt, selectedTicketId], setProdName, setError
  )
  const activePreview = change.value
  const promotion = activePreview && 'promotionOf' in activePreview ? activePreview : null
  const rollback = activePreview && 'rollbackOf' in activePreview ? activePreview : null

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
    change.clear()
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

  const selectApplication = (id: string): void => {
    setDraft(null)
    setSelectedId(id)
  }

  const updateDraft = (updater: (current: Draft) => Draft): void => {
    setDraft((current) => (current ? updater(current) : current))
  }

  const changeImageTag = (value: string): void => {
    change.clear()
    setImageTag(value)
  }

  const openEditor = (app: ReleaseApplication | null): void => {
    setError(null)
    setNotice(null)
    change.clear()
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
      await change.prepare(() => window.api.releases.prepare({
        applicationId: selected.id,
        imageTag: tag,
        ...(ticket ? { ticketId: ticket.id } : {})
      }))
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
      const result = await change.prepare(() => window.api.releases.prepareRollback(selected.id))
      if (result) setImageTag(result.imageTag)
    } catch (rollbackError) {
      setError(toMessage(rollbackError))
    } finally {
      setBusy(null)
    }
  }

  const execute = async (): Promise<void> => {
    if (!activePreview || !prodReady || activePreview.precheck?.gate === 'stop' || !change.consume()) return
    setBusy('execute')
    setError(null)
    const action = promotion ? '晋升' : rollback ? '回滚' : '发布'
    try {
      const input = {
        previewId: activePreview.previewId,
        ...(activePreview.env === 'prod' ? { confirmedName: prodName } : {})
      }
      const record = rollback
        ? await window.api.releases.executeRollback(input)
        : await window.api.releases.execute(input)
      if (promotion) setSelectedId(promotion.applicationId)
      setNotice(action + '已启动 · ' + record.applicationName + ' · ' + record.imageTag + '（部署 v' + record.deployVersion + '）')
    } catch (error) {
      setError(toMessage(error) + '。请先核对发布记录，避免重复提交。')
    } finally {
      setRefreshTick((value) => value + 1)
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
    const sourceReleaseId = target.sourceRelease.id
    setBusy('promote')
    setError(null)
    setNotice(null)
    try {
      const result = await change.prepare(() => window.api.releases.preparePromotion({
        sourceReleaseId,
        targetApplicationId: target.application.id,
        ...(ticket ? { ticketId: ticket.id } : {})
      }))
      if (result) setImageTag(result.imageTag)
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

  const closeFreeze = (): void => {
    setShowFreeze(false)
    setFreezeDraft(null)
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

  const changeWebhookHmacSecret = (value: string): void => {
    setWebhookHmacSecret(value)
    setWebhookClearHmac(false)
  }

  const changeWebhookClearHmac = (value: boolean): void => {
    setWebhookClearHmac(value)
    if (value) setWebhookHmacSecret('')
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

  const changeBatchEnv = (value: Environment): void => {
    setBatchEnv(value)
    setBatchSelected({})
    setBatchPreview(null)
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

  const changeBatchTag = (appId: string, value: string): void => {
    setBatchTags((current) => ({ ...current, [appId]: value }))
  }

  const changeBatchTicket = (appId: string, value: string): void => {
    setBatchTickets((current) => ({ ...current, [appId]: value }))
  }

  const changeBatchConfirmName = (appId: string, value: string): void => {
    setBatchConfirmNames((current) => ({ ...current, [appId]: value }))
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

  const refreshBatchPlan = (): void => {
    if (!batchPlan) return
    void window.api.releases
      .batchDetail(batchPlan.id)
      .then(setBatchPlan)
      .catch((planError) => setError(toMessage(planError)))
  }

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

  return (
    <div className="mx-auto flex h-full max-w-[1180px] gap-4 p-6">
      <ReleaseApplicationList
        apps={apps}
        selectedId={selectedId}
        draftOpen={draft !== null}
        busy={busy}
        onSelect={selectApplication}
        onNew={() => openEditor(null)}
        onOpenTickets={() => void openTickets()}
        onOpenBatch={openBatch}
        onOpenFreeze={() => void openFreeze()}
        onOpenWebhook={() => void openWebhook()}
      />

      <main className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
        {!draft && <ProjectPipeline tickets={tickets} openTickets={id=>void openTickets(id)}
          changed={()=>setRefreshTick(v=>v+1)} />}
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
          <ReleasePlanForm
            draft={draft}
            connections={connections}
            hasRegistrySecret={selected?.hasRegistrySecret === true}
            busy={busy}
            onChange={updateDraft}
            onSave={() => void save()}
            onCancel={() => setDraft(null)}
          />
        )}

        {!draft && selected && (
          <>
            <ReleasePreview
              selected={selected}
              selectedConnection={selectedConnection}
              promotionTargets={promotionTargets}
              activePreview={activePreview}
              promotion={promotion}
              rollback={rollback}
              imageTag={imageTag}
              approvedTicketsForSelected={approvedTicketsForSelected}
              effectiveTicketId={effectiveTicketId}
              prodName={prodName}
              prodReady={prodReady}
              busy={busy}
              onImageTagChange={changeImageTag}
              onTicketChange={setSelectedTicketId}
              onProdNameChange={setProdName}
              onEdit={() => openEditor(selected)}
              onRemove={() => void remove(selected)}
              onPrepare={() => void prepare()}
              onOpenTickets={(applicationId) => void openTickets(applicationId)}
              onPreparePromotion={(target) => void preparePromotionFrom(target)}
              onExecute={() => void execute()}
              onClearPreview={() => change.clear()}
            />
            <ReleaseHistory
              releases={releases}
              busy={busy}
              onPrepareRollback={() => void prepareRollback()}
            />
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
        <ReleaseFreezePanel
          windows={freezeWindows}
          draft={freezeDraft}
          busy={busy}
          onClose={closeFreeze}
          onDraftChange={setFreezeDraft}
          onSave={() => void saveFreeze()}
          onRemove={(target) => void removeFreeze(target)}
        />
      )}

      {showWebhook && (
        <ReleaseWebhookPanel
          config={webhookConfig}
          enabled={webhookEnabled}
          port={webhookPort}
          remote={webhookRemote}
          hmacSecret={webhookHmacSecret}
          clearHmac={webhookClearHmac}
          logs={webhookLogs}
          busy={busy}
          onClose={() => setShowWebhook(false)}
          onEnabledChange={setWebhookEnabled}
          onPortChange={setWebhookPort}
          onRemoteChange={setWebhookRemote}
          onHmacSecretChange={changeWebhookHmacSecret}
          onClearHmacChange={changeWebhookClearHmac}
          onSave={() => void saveWebhook()}
          onCopyToken={() => void copyWebhookToken()}
          onRotateToken={() => void rotateWebhookToken()}
        />
      )}

      {showTickets && (
        <ReleaseTicketPanel
          apps={apps}
          tickets={tickets}
          busy={busy}
          applicationId={ticketApplicationId}
          imageTag={ticketImageTag}
          reason={ticketReason}
          validHours={ticketValidHours}
          approver={ticketApprover}
          onClose={() => setShowTickets(false)}
          onApplicationIdChange={setTicketApplicationId}
          onImageTagChange={setTicketImageTag}
          onReasonChange={setTicketReason}
          onValidHoursChange={setTicketValidHours}
          onApproverChange={setTicketApprover}
          onCreate={() => void createTicket()}
          onRefresh={() => void refreshTickets()}
          onDecide={(ticket, action) => void decideTicket(ticket, action)}
          onCancel={(ticket) => void cancelTicket(ticket)}
        />
      )}

      {showBatch && (
        <ReleaseBatchPanel
          apps={apps}
          tickets={tickets}
          busy={busy}
          name={batchName}
          env={batchEnv}
          selected={batchSelected}
          tags={batchTags}
          appTickets={batchTickets}
          mode={batchMode}
          count={batchCount}
          percent={batchPercent}
          intervalSec={batchIntervalSec}
          stopOnFailure={batchStopOnFailure}
          preview={batchPreview}
          plan={batchPlan}
          confirmNames={batchConfirmNames}
          onClose={closeBatch}
          onNameChange={setBatchName}
          onEnvChange={changeBatchEnv}
          onToggleApp={toggleBatchApp}
          onTagChange={changeBatchTag}
          onTicketChange={changeBatchTicket}
          onModeChange={setBatchMode}
          onCountChange={setBatchCount}
          onPercentChange={setBatchPercent}
          onIntervalSecChange={setBatchIntervalSec}
          onStopOnFailureChange={setBatchStopOnFailure}
          onConfirmNameChange={changeBatchConfirmName}
          onPrepare={() => void prepareBatch()}
          onExecute={() => void executeBatch()}
          onCancelPreview={() => setBatchPreview(null)}
          onRefreshPlan={refreshBatchPlan}
        />
      )}
    </div>
  )
}
