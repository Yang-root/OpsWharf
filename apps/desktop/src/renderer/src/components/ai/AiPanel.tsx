import { confirmAction, notify } from '../../lib/feedback'
import { AgentTaskHistory } from './AgentTaskHistory'
import { useConnectionStore } from '../../stores/connection.store'
import { TaskScopePicker } from './TaskScopePicker'
import { attachmentKey, resolveTargets } from './task-targets'
import {
  CONTEXT_WARN_KEY,
  CONTEXT_WARN_OPTIONS,
  readContextWarnThreshold,
  type ContextWarnThreshold
} from '../../lib/context-warn'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowDown,
  Check,
  ChevronDown,
  CloudUpload,
  Download,
  History,
  KeyRound,
  Loader2,
  Paperclip,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  X
} from 'lucide-react'
import type { AiWorkspaceContext } from '@shared/api'
import { useAiStore, type AiMessage } from '../../stores/ai.store'
import { useLayoutStore, type AiMode } from '../../stores/layout.store'
import { SegmentedControl } from '../ui/SegmentedControl'
import { useUiStore } from '../../stores/ui.store'
import { useWorkspaceStore } from '../../stores/workspace.store'
import { AiAuditDialog } from './AiAuditDialog'
import { AiGovernancePopover } from './AiGovernancePopover'
import { AiMessageItem } from './AiMessage'
import { ExpertRoleSelect } from './ExpertRoleSelect'
import { SessionApprovalGrantsBar } from './SessionApprovalGrantsBar'
import { useAttachmentDraft } from './AttachmentDraft'
import type { AttachmentMeta } from '@shared/api'

const MODES: { id: AiMode; label: string }[] = [
  { id: 'copilot', label: 'Copilot' },
  { id: 'agent', label: 'Agent' }
]

const HINT: Record<AiMode, { title: string; body: string }> = {
  copilot: {
    title: '知识问答与数据库只读建议',
    body: '结合当前 SQL / MongoDB / Redis 工作区上下文与本地知识库回答服务器与容器问题，生成只读查询建议；不连接服务器、不执行操作，需要执行请切到 Agent。'
  },
  agent: {
    title: '自主排障',
    body: '描述目标，Agent 会用只读工具排查并给出证据链；写操作与受控脚本需逐次审批；查询结果自动落到工作区，支持生成柱状图/折线图/饼图。'
  }
}

const PLACEHOLDER: Record<AiMode, string> = {
  copilot: '描述你想要的操作，Enter 发送 · Shift + Enter 换行 · 支持拖入或粘贴附件',
  agent: '描述你想要的操作，Enter 发送 · Shift + Enter 换行 · 支持拖入或粘贴附件'
}

const RING_RADIUS = 6
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

/** 上下文占用圆环；percent 为 null 时只画底环。 */
function ContextRing({ percent, warn }: { percent: number | null; warn?: boolean }) {
  const filled = percent === null ? 0 : Math.min(100, Math.max(0, percent))
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      className="shrink-0 -rotate-90"
      aria-hidden="true"
    >
      <circle
        cx="8"
        cy="8"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        className="opacity-20"
      />
      {filled > 0 ? (
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={`${(filled / 100) * RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
          className={warn ? 'text-amber-400' : undefined}
        />
      ) : null}
    </svg>
  )
}

interface AiPanelProps {
  onClose?: () => void
}

export function AiPanel({ onClose }: AiPanelProps) {
  const aiMode = useLayoutStore((s) => s.aiMode)
  const setAiMode = useLayoutStore((s) => s.setAiMode)
  const hint = HINT[aiMode]

  const status = useAiStore((s) => s.status)
  const messages = useAiStore((s) => s.messages[aiMode])
  const streaming = useAiStore((s) => s.streaming[aiMode])
  const starting = useAiStore((s) => s.starting)
  const error = useAiStore((s) => s.error)
  const notice = useAiStore((s) => s.notice)
  const setNotice = useAiStore((s) => s.setNotice)
  const init = useAiStore((s) => s.init)
  const setApiKey = useAiStore((s) => s.setApiKey)
  const send = useAiStore((s) => s.send)
  const cancel = useAiStore((s) => s.cancel)
  const start = useAiStore((s) => s.start)
  const dismissSuggestion = useAiStore((s) => s.dismissSuggestion)
  const usage = useAiStore((s) => s.usage)
  const role = useAiStore((s) => s.role)
  const setRole = useAiStore((s) => s.setRole)
  const approvalGrants = useAiStore((s) => s.approvalGrants)
  const revokeApprovalGrant = useAiStore((s) => s.revokeApprovalGrant)
  const modelSettings = useAiStore((s) => s.modelSettings)
  const applyActiveModel = useAiStore((s) => s.applyActiveModel)

  const tabs = useWorkspaceStore((s) => s.tabs)
  const activeId = useWorkspaceStore((s) => s.activeId)
  const updateSql = useWorkspaceStore((s) => s.updateSql)
  const inWorkspace = useUiStore(s => s.view === 'workbench')
  const activeTab = inWorkspace ? tabs.find(tab => tab.id === activeId) : undefined
  const activeSqlTab = activeTab?.kind === 'sql' ? activeTab : null
  const activeMongoTab = activeTab?.kind === 'mongo' ? activeTab : null
  const activeRedisTab = activeTab?.kind === 'redis' ? activeTab : null

  const copilotContext: AiWorkspaceContext | undefined = activeSqlTab
    ? {
        kind: 'sql',
        connectionId: activeSqlTab.connectionId,
        sql: activeSqlTab.sql,
        selection: activeSqlTab.selection || undefined,
        error: activeSqlTab.error ?? undefined
      }
    : activeMongoTab
      ? {
          kind: 'mongodb',
          connectionId: activeMongoTab.connectionId,
          database: activeMongoTab.database,
          collection: activeMongoTab.collection,
          operation: activeMongoTab.operation,
          input: activeMongoTab.input,
          field: activeMongoTab.field,
          skip: activeMongoTab.skip,
          limit: activeMongoTab.limit,
          error: activeMongoTab.error ?? undefined
        }
      : activeRedisTab
        ? {
            kind: 'redis',
            connectionId: activeRedisTab.connectionId,
            db: activeRedisTab.copilot.db,
            pattern: activeRedisTab.copilot.pattern,
            command: activeRedisTab.copilot.command,
            ...(activeRedisTab.copilot.selectedKey
              ? { selectedKey: activeRedisTab.copilot.selectedKey }
              : {}),
            ...(activeRedisTab.copilot.selectedType
              ? { selectedType: activeRedisTab.copilot.selectedType }
              : {}),
            ...(activeRedisTab.copilot.selectedTtl !== null
              ? { selectedTtl: activeRedisTab.copilot.selectedTtl }
              : {}),
            error: activeRedisTab.copilot.error ?? undefined
          }
        : undefined

  const contextLabel = activeSqlTab
    ? activeSqlTab.connectionName + ' · ' + activeSqlTab.title
    : activeMongoTab
      ? `MongoDB · ${activeMongoTab.database || '未选库'}/${activeMongoTab.collection || '未选集合'}`
      : activeRedisTab
        ? `Redis · db${activeRedisTab.copilot.db}`
        : '未关联工作区上下文'
  const copilotSuggestions =
    activeMongoTab
      ? ['解释当前筛选或聚合的含义', '优化当前聚合管道', '检查当前查询是否只读安全']
      : activeRedisTab
        ? ['解释当前命令是否只读', '如何用 SCAN 替代 KEYS 查键', '说明当前选中键的类型与 TTL']
        : ['解释当前 SQL 的执行计划', '优化当前查询并给出改写建议', '排查慢查询可能的原因']
  const copilotNotice =
    !copilotContext
      ? '消息和附件可能发给所选模型。'
      : copilotContext.kind === 'mongodb'
        ? '当前 MongoDB 查询条件、分页与错误信息及消息和附件可能发给所选模型；不发送查询结果文档。'
        : copilotContext.kind === 'redis'
          ? '当前 Redis 命令输入、键名摘要与错误信息及消息和附件可能发给所选模型；不发送键值内容。'
          : '当前 SQL、选区、错误信息及消息和附件可能发给所选模型。'
  const userMessages = messages.filter((message) => message.role === 'user')

  const draft = useAiStore((s) => s.drafts[aiMode])
  const updateDraft = useAiStore((s) => s.setDraft)
  const taskScope = useAiStore(s => s.taskScope)
  const taskEpoch = useAiStore(s => s.taskEpoch)
  const connections = useConnectionStore(s => s.items)
  const [editingEpoch, setEditingEpoch] = useState<number>()
  const picking = aiMode === 'agent' && editingEpoch === taskEpoch
  const invalidScope = aiMode === 'agent' && resolveTargets(taskScope.targets,connections).some(t => !t.valid)
  const scopeKey = attachmentKey(aiMode, taskEpoch, activeTab?.connectionId)
  const attachments = useAiStore(s => s.draftFiles[scopeKey]) ?? []
  const setAttachments = (items: AttachmentMeta[]) => {
    useAiStore.setState(state => {
      if (aiMode === 'agent' && state.taskEpoch !== taskEpoch) return state
      const draftFiles = { ...state.draftFiles }
      if (items.length) draftFiles[scopeKey] = items
      else delete draftFiles[scopeKey]
      return { draftFiles }
    })
  }
  useEffect(() => {
    useAiStore.setState(({draftFiles}) => ({
      draftFiles: Object.fromEntries(Object.entries(draftFiles).filter(([key]) =>
        !key.startsWith('agent:') || key === attachmentKey('agent', taskEpoch)))
    }))
  }, [taskEpoch])
  async function applyScope(targets: typeof taskScope.targets, moduleAdmin: boolean) {
    const clear = !!attachments.length || (!!taskScope.incident && !!draft)
    if (clear && !await confirmAction({
      title:'切换任务范围？', message:'切换将清空当前草稿和附件。取消可返回原任务。', confirmLabel:'清空并切换'
    })) return
    const store = useAiStore.getState()
    if (store.taskEpoch !== taskEpoch || store.streaming.agent) return
    if (clear) store.setDraft('agent','')
    store.setTaskScope({targets, moduleAdmin})
    setEditingEpoch(undefined)
  }

  async function runSqlFromChat(sql: string, message: AiMessage): Promise<void> {
    const text = sql.trim()
    if (!text) return
    const connectionStore = useConnectionStore.getState()
    if (!connectionStore.loaded) await connectionStore.load()
    const items = useConnectionStore.getState().items
    const isSqlConn = (item: (typeof items)[number]): boolean =>
      item.type === 'mysql' || item.type === 'postgres' || item.type === 'sqlite'

    // 优先使用消息绑定的连接；Agent 消息则按任务范围 / 当前 SQL 标签推断
    let connection = message.connectionId
      ? items.find((item) => item.id === message.connectionId && isSqlConn(item))
      : undefined
    if (!connection) {
      const scoped = taskScope.targets
        .map((target) =>
          items.find((item) => item.id === target.id && item.updatedAt === target.updatedAt)
        )
        .filter((item): item is (typeof items)[number] => !!item && isSqlConn(item))
      if (scoped.length === 1) connection = scoped[0]
      else if (scoped.length > 1) {
        connection = scoped.find((item) => item.id === activeSqlTab?.connectionId) ?? scoped[0]
      }
    }
    if (!connection && activeSqlTab) {
      connection = items.find((item) => item.id === activeSqlTab.connectionId && isSqlConn(item))
    }
    if (!connection) {
      const allSql = items.filter(isSqlConn)
      if (allSql.length === 1) connection = allSql[0]
    }
    if (!connection) {
      useAiStore.getState().setNotice('未找到可用的 SQL 连接，请先打开 SQL 工作区或选择任务范围后再执行')
      return
    }

    useUiStore.getState().setView('workbench')
    const workspace = useWorkspaceStore.getState()
    const existing = workspace.tabs.find(
      (tab) => tab.kind === 'sql' && tab.connectionId === connection.id && tab.sql.trim() === text
    )
    let tabId: string
    if (existing) {
      tabId = existing.id
      workspace.setActive(tabId)
    } else {
      // 不复用已有内容不同的查询标签，避免覆盖用户正在编辑的 SQL
      workspace.openSqlTab(connection, true)
      const current = useWorkspaceStore.getState()
      const created = current.tabs.find((tab) => tab.id === current.activeId)
      if (!created || created.kind !== 'sql') {
        useAiStore.getState().setNotice('无法打开 SQL 工作区，请稍后重试')
        return
      }
      tabId = created.id
      current.updateSql(tabId, text)
    }

    await useWorkspaceStore.getState().run(tabId)
    const done = useWorkspaceStore.getState().tabs.find((tab) => tab.id === tabId)
    if (done && done.kind === 'sql') {
      if (done.error) notify(`SQL 执行失败：${done.error}`, 'error')
      else if (done.pendingWrite) useAiStore.getState().setNotice('该语句包含写操作，已在 SQL 工作区等待确认')
      else if (done.result) {
        notify(
          `SQL 执行完成${done.result.rows.length ? ` · ${done.result.rows.length} 行` : ''} · ${done.result.durationMs}ms`
        )
      }
    }
  }

  const setDraft = (text: string): void => {
    updateDraft(aiMode, text)
  }
  const [apiKey, setApiKeyInput] = useState('')
  const setAuditNotice = (message: string | null, kind: 'success' | 'error' = 'success'): void => { if (message) notify(message, kind) }
  const [governanceOpen, setGovernanceOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const governanceTrigger = useRef<HTMLButtonElement>(null)
  const auditTrigger = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const messageNodes = useRef(new Map<string, HTMLDivElement>())
  const followingRef = useRef(true)
  const previousModeRef = useRef(aiMode)
  const [showScrollToLatest, setShowScrollToLatest] = useState(false)
  const [hoverTick, setHoverTick] = useState<number | null>(null)
  const [hoverTip, setHoverTip] = useState<{ top: number; left: number; text: string } | null>(null)
  const [navHovered, setNavHovered] = useState(false)
  const [warnAt, setWarnAt] = useState<ContextWarnThreshold | null>(readContextWarnThreshold)
  const [warnOpen, setWarnOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [modelBusy, setModelBusy] = useState(false)

  const modeUsage = usage?.[aiMode] ?? null
  const contextPercent = modeUsage?.percent ?? null
  useEffect(() => {
    const refresh = () => setWarnAt(readContextWarnThreshold())
    window.addEventListener('preferences-restored', refresh)
    return () => window.removeEventListener('preferences-restored', refresh)
  }, [])
  const contextWarn = warnAt !== null && contextPercent !== null && contextPercent >= warnAt
  const usageDetail =
    modeUsage?.used != null && modeUsage?.size != null
      ? `已用 ${modeUsage.used} / ${modeUsage.size} tokens`
      : null
  const configured = status?.configured === true
  const ready = status?.state === 'ready'
  const availableProviders = (modelSettings?.providers ?? []).filter(
    (provider) => provider.available && provider.models.length > 0
  )
  const activeProviderId = modelSettings?.active?.providerId ?? status?.provider ?? null
  const activeModelId = modelSettings?.active?.modelId ?? status?.model ?? null
  const activeModelConfig = availableProviders
    .find((provider) => provider.providerId === activeProviderId)
    ?.models.find((model) => model.id === activeModelId)
  const currentModelLabel =
    activeModelConfig?.label?.trim() || activeModelConfig?.id || activeModelId || status?.model || '未选择模型'
  const canSwitchModel = availableProviders.length > 0 && !streaming && !starting && !modelBusy
  const switchModel = async (providerId: string, modelId: string): Promise<void> => {
    if (streaming || starting || modelBusy) return
    if (providerId === activeProviderId && modelId === activeModelId) {
      setModelOpen(false)
      return
    }
    setModelBusy(true)
    try {
      await applyActiveModel({ providerId, modelId })
      setModelOpen(false)
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : '切换模型失败')
    } finally {
      setModelBusy(false)
    }
  }

  // 输入框内的附件草稿：回形针按钮、拖拽、粘贴共用同一套导入逻辑
  const attachmentDraft = useAttachmentDraft({
    items: attachments,
    onChange: setAttachments,
    disabled: !ready || streaming,
    imageInput: status?.imageInput === true
  })
  // 拖拽文件悬停在输入框上方时展示上传区；回形针按钮则直接打开本机文件选择框
  const showUploadZone = attachmentDraft.dragging

  function scrollToLatest(): void {
    followingRef.current = true
    setShowScrollToLatest(false)
    const node = listRef.current
    if (node) node.scrollTop = node.scrollHeight
  }

  function updateWarnThreshold(value: ContextWarnThreshold | null): void {
    setWarnOpen(false)
    setWarnAt(value)
    try {
      window.localStorage.setItem(CONTEXT_WARN_KEY, value === null ? 'off' : String(value))
    } catch {
      // 本地存储不可用时仅本次生效
    }
  }

  /** 导航刻度：滚到指定消息顶部附近，跟随时长由现有滚动逻辑接管。 */
  function scrollToMessage(id: string): void {
    const list = listRef.current
    const node = messageNodes.current.get(id)
    if (!list || !node) return
    const top =
      node.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop - 12
    list.scrollTo({ top, behavior: 'smooth' })
  }

  const exportAudit = async (): Promise<void> => {
    setAuditNotice(null)
    try {
      const result = await window.api.ai.exportAudit()
      setAuditNotice(result.saved ? `已导出审计：${result.path}` : null)
    } catch (error) {
      setAuditNotice(error instanceof Error ? error.message : '导出审计失败', 'error')
    }
  }

  useEffect(() => {
    void init()
  }, [init])

  useLayoutEffect(() => {
    if (previousModeRef.current !== aiMode) {
      previousModeRef.current = aiMode
      followingRef.current = true
      setShowScrollToLatest(false)
    }
    const node = listRef.current
    // 阅读历史内容时保留位置，只有仍跟随底部才追加滚动。
    if (node && followingRef.current) node.scrollTop = node.scrollHeight
  }, [aiMode, messages, streaming, configured])

  useLayoutEffect(() => {
    const node = inputRef.current
    if (!node) return
    node.style.height = 'auto'
    node.style.height = `${Math.min(160, Math.max(44, node.scrollHeight))}px`
  }, [draft, aiMode, configured])

  useEffect(() => {
    const node = listRef.current
    if (!node) return
    const observer = new ResizeObserver(() => {
      if (followingRef.current) node.scrollTop = node.scrollHeight
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [configured])


  const submit = (): void => {
    const hasText = draft.trim().length > 0
    const usable = attachments.filter((item) => item.status === 'ready')
    const blocked = attachments.some((item) => item.status === 'failed')
    if (!ready || streaming || blocked || attachmentDraft.busy || picking || invalidScope) return
    if (!hasText && usable.length === 0) return

    const text = draft
    const attachmentIds = usable.map((item) => item.id)
    const attachmentNames = usable.map((item) => item.name)
    setDraft('')
    setAttachments([])
    scrollToLatest()
    const context = aiMode === 'copilot' ? copilotContext : undefined

    void send(aiMode, text, {
      context,
      attachmentIds,
      attachmentNames
    })
  }

  return (
    <div className="ai-panel relative flex h-full flex-col overflow-y-auto bg-panel">
      <div className="ai-panel-header flex min-h-14 shrink-0 flex-wrap items-center gap-2.5 border-b border-line/70 px-4 pb-3 pt-3.5">
        <span className="brand-tile h-9 w-9 rounded-full">
          <Sparkles size={16} />
        </span>
        <div className="min-w-0">
          <p className="text-[14px] font-semibold tracking-[-0.01em] text-ink">AI 助手</p>
          <p className="truncate text-[11px] text-muted">{hint.title}</p>
        </div>

        <div className="ai-header-actions ml-auto flex shrink-0 items-center gap-1">
          {aiMode==='agent' && <AgentTaskHistory/>}
          <div className="flex items-center gap-0.5">
          <button
            ref={governanceTrigger}
            type="button"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => {
              setAuditOpen(false)
              setGovernanceOpen((open) => !open)
            }}
            title="AI 治理与用量"
            aria-label="AI 治理与用量"
            aria-expanded={governanceOpen}
            className={`icon-btn h-7 w-6 ${governanceOpen ? 'text-brand' : ''}`}
          >
            <ShieldCheck size={13} />
          </button>
          <button
            ref={auditTrigger}
            type="button"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => {
              setGovernanceOpen(false)
              setAuditOpen((open) => !open)
            }}
            title="会话审计与回溯"
            aria-label="会话审计与回溯"
            aria-expanded={auditOpen}
            className={`icon-btn h-7 w-6 ${auditOpen ? 'text-brand' : ''}`}
          >
            <History size={13} />
          </button>
          <button
            type="button"
            onClick={() => void exportAudit()}
            title="导出审计日志"
            aria-label="导出审计日志"
            className="icon-btn h-7 w-6"
          >
            <Download size={13} />
          </button>
        </div>
        <SegmentedControl
            aria-label="AI 模式"
            size="sm"
            value={aiMode}
            onChange={(value) => setAiMode(value as AiMode)}
            options={MODES}
          />
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="收起 AI"
              aria-label="收起 AI"
              className="icon-btn h-7 w-7"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {governanceOpen ? (
        <AiGovernancePopover onClose={() => { setGovernanceOpen(false); governanceTrigger.current?.focus() }} />
      ) : null}

      {auditOpen ? (
        <AiAuditDialog mode={aiMode} onClose={() => { setAuditOpen(false); auditTrigger.current?.focus() }} />
      ) : null}



      {!configured ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-6">
          <div className="w-full max-w-[300px] text-center">
            <div className="brand-tile mx-auto mb-3 h-12 w-12 rounded-2xl">
              <KeyRound size={20} />
            </div>
            <p className="text-[12px] font-medium text-ink">配置模型 API Key</p>
            <p className="mt-1 text-[12px] leading-5 text-muted">
              Key 经系统加密保存在本机，仅用于启动本地 AI 引擎；多提供商可在设置中管理。
            </p>
            {status?.provider && status.provider !== 'deepseek-official' ? (
              <button
                type="button"
                className="btn btn-primary mt-4 w-full"
                onClick={() => useUiStore.getState().setView('settings')}
              >
                前往设置为该提供商填写密钥
              </button>
            ) : (
              <form
                className="mt-4 flex flex-col gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (apiKey.trim()) void setApiKey(apiKey)
                }}
              >
                <input
                  type="password"
                  value={apiKey}
                  onChange={(event) => setApiKeyInput(event.target.value)}
                  placeholder="sk-..."
                  className="field font-mono"
                />
                <button
                  type="submit"
                  disabled={starting || !apiKey.trim()}
                  className="btn btn-primary w-full"
                >
                  {starting ? '启动中…' : '保存并启动'}
                </button>
              </form>
            )}
            {error ? <p className="mt-2 text-[12px] leading-4 text-danger">{error}</p> : null}
          </div>
        </div>
      ) : (
        <>
          {aiMode === 'agent' && (
            <SessionApprovalGrantsBar
              grants={approvalGrants}
              onRevoke={(grantId) => void revokeApprovalGrant({ grantId })}
              onRevokeAll={() => void revokeApprovalGrant({ all: true })}
            />
          )}
          <div className="relative flex min-h-0 flex-1">
          {userMessages.length >= 2 && (
            <>
              <div
                className="absolute left-0 top-1/2 z-10 -translate-y-1/2 py-2"
                onMouseEnter={() => setNavHovered(true)}
                onMouseLeave={() => {
                  setNavHovered(false)
                  setHoverTick(null)
                  setHoverTip(null)
                }}
              >
                <nav
                  aria-label="对话历史"
                  onScroll={() => setHoverTip(null)}
                  className={`flex max-h-[70vh] flex-col items-center ${
                    navHovered ? 'overflow-y-auto' : 'overflow-hidden'
                  }`}
                >
                  {userMessages.map((message, turnIndex) => {
                    if (!navHovered && turnIndex < userMessages.length - 5) return null
                    // 悬停刻度呈镜头效果：选中最长，向两侧按距离递减
                    const distance = hoverTick === null ? null : Math.abs(turnIndex - hoverTick)
                    const width =
                      distance === null ? 8 : distance === 0 ? 24 : distance === 1 ? 16 : distance === 2 ? 10 : 8
                    const opacity =
                      distance === null
                        ? 0.35
                        : distance === 0
                          ? 0.85
                          : distance === 1
                            ? 0.5
                            : distance === 2
                              ? 0.32
                              : 0.2
                    return (
                      <button
                        key={message.id}
                        type="button"
                        onClick={() => scrollToMessage(message.id)}
                        onMouseEnter={(event) => {
                          setHoverTick(turnIndex)
                          const rect = event.currentTarget.getBoundingClientRect()
                          setHoverTip({
                            top: rect.top + rect.height / 2,
                            left: rect.right + 8,
                            text: message.text || '（附件消息）'
                          })
                        }}
                        title={`第 ${turnIndex + 1} 条提问：${message.text.slice(0, 50)}`}
                        aria-label={`跳转到第 ${turnIndex + 1} 条提问`}
                        className="flex h-[7px] w-7 shrink-0 items-center justify-center"
                      >
                        <span
                          className="h-[3px] rounded-full bg-muted transition-all duration-150 ease-out"
                          style={{ width, opacity }}
                        />
                      </button>
                    )
                  })}
                </nav>
              </div>
              {hoverTip ? (
                <div
                  className="pointer-events-none fixed z-50 -translate-y-1/2"
                  style={{ top: hoverTip.top, left: hoverTip.left }}
                  role="tooltip"
                >
                  <div className="relative w-max max-w-[280px]">
                    <div className="rounded-[10px] border border-line bg-panel px-3 py-1.5 shadow-[var(--app-shadow-pop)]">
                      <p className="truncate text-[12px] font-medium leading-5 text-ink">
                        {hoverTip.text}
                      </p>
                    </div>
                  </div>
                </div>
              ) : null}
            </>
          )}
          <div
            ref={listRef}
            role="region"
            aria-label="AI 对话记录"
            onScroll={(event) => {
              const node = event.currentTarget
              const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight <= 64
              followingRef.current = nearBottom
              setShowScrollToLatest(!nearBottom)
            }}
            className={`h-full min-w-0 flex-1 space-y-5 overflow-y-auto overscroll-contain py-5 pr-3 ${
              userMessages.length >= 2 ? 'pl-7' : 'pl-3'
            }`}
          >
            {messages.length === 0 ? (
              <div className="flex min-h-full items-center justify-center">
                <div className="min-w-0 max-w-[300px] text-center">
                  <div className="relative mx-auto mb-4 h-14 w-14">
                    <span className="absolute inset-0 rounded-[20px] bg-brand/25 blur-xl" aria-hidden />
                    <div className="brand-tile relative h-full w-full rounded-[20px]">
                      <Sparkles size={22} />
                    </div>
                  </div>
                  <p className="text-[14px] font-semibold tracking-[-0.01em] text-ink">{hint.title}</p>
                  <p className="mt-1.5 text-[12px] leading-5 text-muted">{hint.body}</p>
                  {aiMode === 'copilot' && <div className="mt-3">
                    <span className="block truncate text-[12px] text-muted" title={contextLabel}>{contextLabel}</span>
                  </div>}
                  {!draft && <div className="mt-5 flex flex-col items-stretch gap-1.5">
                    {(aiMode === 'copilot'
                      ? copilotSuggestions
                      : ['检查当前连接的健康状态', '找出最近失败的任务并分析', '盘点服务器资源水位']
                    ).map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        disabled={!ready || streaming}
                        onClick={() => setDraft(suggestion)}
                        className="suggest-chip justify-center"
                      >
                        <Sparkles size={11} aria-hidden />
                        {suggestion}
                      </button>
                    ))}
                  </div>}
                </div>
              </div>
            ) : (
              messages.map((message, index) => {
                const targetTab =
                  activeSqlTab && message.connectionId === activeSqlTab.connectionId
                    ? activeSqlTab
                    : null
                const isStreaming =
                  streaming && message.role === 'assistant' && index === messages.length - 1

                return (
                  <div
                    key={message.id}
                    ref={(node) => {
                      if (node) messageNodes.current.set(message.id, node)
                      else messageNodes.current.delete(message.id)
                    }}
                  >
                    <AiMessageItem
                      message={message}
                      targetTab={targetTab}
                      streaming={isStreaming}
                      onApply={(tabId, sql, messageId) => {
                        updateSql(tabId, sql)
                        dismissSuggestion('copilot', messageId)
                      }}
                      onDismiss={(messageId) => dismissSuggestion('copilot', messageId)}
                      onRunSql={
                        message.contextKind === undefined || message.contextKind === 'sql'
                          ? (sql) => runSqlFromChat(sql, message)
                          : undefined
                      }
                    />
                  </div>
                )
              })
            )}
            </div>
          {showScrollToLatest && (
            <button
              type="button"
              onClick={scrollToLatest}
              className="btn btn-secondary absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-[var(--app-shadow-pop)]"
            >
              <ArrowDown size={13} />
              回到最新
            </button>
          )}
          </div>

          {notice ? (
            <div className="mx-3 mb-2 flex shrink-0 items-start gap-2 rounded-2xl bg-warn-bg px-3 py-2 text-[12px] leading-4 text-warn">
              <AlertCircle size={12} className="mt-0.5 shrink-0" />
              <span className="min-w-0 flex-1">{notice}</span>
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => setNotice(null)}
                className="shrink-0 rounded p-0.5 hover:bg-panel-soft hover:text-ink"
              >
                <X size={11} />
              </button>
            </div>
          ) : null}

          {error ? (
            <p className="mx-3 mb-2 shrink-0 rounded-2xl bg-danger-bg px-3 py-2 text-[12px] leading-4 text-danger">
              {error}
            </p>
          ) : null}

          <div className="shrink-0 px-3 pb-4 pt-1">
            <div
              {...attachmentDraft.zoneProps}
              className={`rounded-[22px] border bg-panel p-2.5 shadow-[var(--app-shadow-card)] transition-all duration-200 focus-within:border-brand/45 focus-within:shadow-[var(--app-shadow-hover)] focus-within:ring-4 focus-within:ring-brand/10 ${
                attachmentDraft.dragging ? 'border-brand ring-4 ring-brand/10' : 'border-line'
              }`}
            >
              {attachmentDraft.hiddenInput}
              {attachmentDraft.chips}
              {showUploadZone ? (
                <div
                  role="button"
                  tabIndex={0}
                  aria-label="上传文件"
                  onClick={() => {
                    if (!attachmentDraft.busy) attachmentDraft.openPicker()
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      if (!attachmentDraft.busy) attachmentDraft.openPicker()
                    }
                  }}
                  className={`relative flex min-h-[124px] cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border border-dashed px-3 py-4 text-center transition-colors ${
                    attachmentDraft.dragging
                      ? 'border-brand bg-brand-soft/40'
                      : 'border-line bg-panel-soft/40 hover:border-brand/45 hover:bg-panel-soft/70'
                  }`}
                >
                  <span
                    className={`grid h-10 w-10 place-items-center rounded-full bg-panel-soft ${
                      attachmentDraft.busy ? 'text-brand' : 'text-muted'
                    }`}
                  >
                    {attachmentDraft.busy ? (
                      <Loader2 size={18} className="animate-spin" />
                    ) : (
                      <CloudUpload size={17} strokeWidth={1.8} />
                    )}
                  </span>
                  <span className="text-[13px] leading-5 text-ink/85">
                    {attachmentDraft.busy ? (
                      '正在上传处理…'
                    ) : (
                      <>
                        拖放上传或 <span className="font-medium text-brand">选择</span>
                      </>
                    )}
                  </span>
                  <span className="text-[11px] leading-4 text-muted/80">
                    PDF、DOCX、TXT、PNG、JPG 等（最大 5 MB，最多 5 个）
                  </span>
                </div>
              ) : (
              <textarea
                ref={inputRef}
                aria-label={aiMode === 'agent' ? '排查目标' : '查询需求'}
                rows={2}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    submit()
                  }
                }}
                placeholder={ready ? PLACEHOLDER[aiMode] : 'AI 引擎未就绪'}
                disabled={!ready}
                className="max-h-40 min-h-11 w-full resize-none overflow-y-auto bg-transparent px-1.5 pt-1 text-body leading-5 text-ink placeholder:text-muted/60 focus:outline-none disabled:opacity-60"
              />
              )}
              <div className="ai-composer-footer mt-1 flex flex-wrap items-end justify-between gap-2 px-1">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!ready || streaming || attachmentDraft.busy}
                    onClick={attachmentDraft.openPicker}
                    title="添加附件（也可以把文件拖进来或直接粘贴图片）"
                    aria-label="添加附件"
                    className={`icon-btn h-7 w-7 shrink-0 ${attachmentDraft.busy ? 'text-brand' : ''}`}
                  >
                    {attachmentDraft.busy ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Paperclip size={13} />
                    )}
                  </button>
                  {aiMode === 'agent' ? (
                    <>
                      <ExpertRoleSelect value={role} onChange={setRole} />
                      <TaskScopePicker
                        key={taskEpoch}
                        scope={taskScope}
                        items={connections}
                        disabled={streaming || attachmentDraft.busy}
                        open={picking}
                        changeOpen={(open) => setEditingEpoch(open ? taskEpoch : undefined)}
                        apply={(targets, admin) => void applyScope(targets, admin)}
                      />
                    </>
                  ) : (
                    <span
                      className="ai-context-label min-w-0 flex-1 truncate text-[12px] text-muted"
                      title={contextLabel}
                    >
                      {contextLabel}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <div className="relative flex items-center">
                    <button
                      type="button"
                      onClick={() => setWarnOpen((open) => !open)}
                      aria-expanded={warnOpen}
                      aria-label="上下文占用与提醒阈值"
                      className={`flex h-[22px] items-center gap-1 text-[12px] leading-none transition-colors hover:text-ink ${
                        contextWarn ? 'text-amber-500' : 'text-muted'
                      }`}
                      title={
                        contextPercent === null
                          ? '暂无上下文用量'
                          : `上下文使用 ${contextPercent}%${usageDetail ? `（${usageDetail}）` : ''}${
                              contextWarn ? ` · 已超过提醒阈值 ${warnAt}%` : ''
                            }`
                      }
                    >
                      <ContextRing percent={contextPercent} warn={contextWarn} />
                      {contextPercent === null ? null : (
                        <span className="whitespace-nowrap font-medium tabular-nums">{contextPercent}%</span>
                      )}
                    </button>
                    {warnOpen ? (
                      <div className="absolute bottom-full right-0 z-40 mb-1.5 w-48 rounded-2xl border border-line bg-panel p-2 shadow-[var(--app-shadow-pop)]">
                        <p className="px-1 pb-1.5 text-[11px] text-muted">占用提醒阈值</p>
                        <div className="flex items-center gap-1">
                          {CONTEXT_WARN_OPTIONS.map((value) => (
                            <button
                              key={value}
                              type="button"
                              onClick={() => updateWarnThreshold(value)}
                              className={`flex-1 rounded-md px-1 py-1 text-[12px] transition-colors ${
                                warnAt === value
                                  ? 'bg-brand-soft text-brand'
                                  : 'text-muted hover:bg-panel-soft hover:text-ink'
                              }`}
                            >
                              {value}%
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() => updateWarnThreshold(null)}
                            className={`flex-1 rounded-md px-1 py-1 text-[12px] transition-colors ${
                              warnAt === null
                                ? 'bg-brand-soft text-brand'
                                : 'text-muted hover:bg-panel-soft hover:text-ink'
                            }`}
                          >
                            关闭
                          </button>
                        </div>
                        <p className="px-1 pt-1.5 text-[11px] leading-4 text-muted">
                          达到阈值时圆环变为琥珀色；窗口大小由模型决定。
                        </p>
                      </div>
                    ) : null}
                  </div>
                  <span className="flex items-center gap-1 text-[12px] text-muted">
                    {status?.state === 'ready'
                      ? '就绪'
                      : status?.state === 'starting'
                        ? '启动中…'
                        : status?.state === 'error'
                          ? '异常'
                          : '已停止'}
                    {status?.state === 'error' || status?.state === 'stopped' ? (
                      <button
                        type="button"
                        onClick={() => void start()}
                        className="text-brand hover:underline"
                      >
                        重试
                      </button>
                    ) : null}
                  </span>
                  <div className="relative flex items-center">
                    {modelOpen ? (
                      <div
                        className="fixed inset-0 z-30"
                        aria-hidden
                        onClick={() => setModelOpen(false)}
                      />
                    ) : null}
                    <button
                      type="button"
                      disabled={!canSwitchModel}
                      onClick={() => {
                        setWarnOpen(false)
                        setModelOpen((open) => !open)
                      }}
                      aria-label="选择模型"
                      aria-expanded={modelOpen}
                      title={
                        canSwitchModel
                          ? `当前模型：${currentModelLabel}，点击切换`
                          : `当前模型：${currentModelLabel}`
                      }
                      className="flex h-7 min-w-0 max-w-[128px] items-center gap-1 rounded-lg px-1.5 text-[12px] text-muted transition-colors hover:bg-panel-soft hover:text-ink disabled:cursor-default disabled:opacity-55"
                    >
                      <span className="truncate">{currentModelLabel}</span>
                      <ChevronDown size={11} className="shrink-0 opacity-70" aria-hidden />
                    </button>
                    {modelOpen ? (
                      <div className="absolute bottom-full right-0 z-40 mb-1.5 max-h-64 w-56 overflow-y-auto rounded-2xl border border-line bg-panel p-1.5 shadow-[var(--app-shadow-pop)]">
                        <p className="px-2 pb-1 pt-1 text-[11px] text-muted">选择模型</p>
                        {availableProviders.length === 0 ? (
                          <p className="px-2 py-1.5 text-[12px] leading-4 text-muted">
                            请先在设置中配置并启用模型
                          </p>
                        ) : (
                          availableProviders.map((provider) => (
                            <div key={provider.providerId} className="mb-1 last:mb-0">
                              {availableProviders.length > 1 ? (
                                <p className="truncate px-2 pb-0.5 pt-1 text-[10.5px] text-muted/80">
                                  {provider.label}
                                </p>
                              ) : null}
                              {provider.models.map((model) => {
                                const active =
                                  provider.providerId === activeProviderId && model.id === activeModelId
                                const label = model.label?.trim() || model.id
                                return (
                                  <button
                                    key={model.id}
                                    type="button"
                                    onClick={() => void switchModel(provider.providerId, model.id)}
                                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors ${
                                      active
                                        ? 'bg-brand-soft text-brand'
                                        : 'text-ink/80 hover:bg-panel-soft hover:text-ink'
                                    }`}
                                  >
                                    <span className="min-w-0 truncate" title={label}>
                                      {label}
                                    </span>
                                    {active ? <Check size={12} className="shrink-0" aria-hidden /> : null}
                                  </button>
                                )
                              })}
                            </div>
                          ))
                        )}
                      </div>
                    ) : null}
                  </div>
                  {streaming ? (
                    <button
                      type="button"
                      onClick={() => void cancel(aiMode)}
                      title="停止"
                      aria-label="停止回复"
                      className="grid h-8 w-8 place-items-center rounded-full bg-danger-bg text-danger transition-colors hover:bg-danger-bg/80"
                    >
                      <Square size={14} fill="currentColor" strokeWidth={0} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={submit}
                      disabled={
                        !ready ||
                        picking || invalidScope ||
                        attachmentDraft.busy ||
                        !(draft.trim() || attachments.some((item) => item.status === 'ready')) ||
                        attachments.some((item) => item.status === 'failed')
                      }
                      title="发送"
                      aria-label="发送消息"
                      className="grid h-8 w-8 place-items-center rounded-full bg-brand text-[var(--app-brand-ink)] shadow-[0_1px_2px_rgba(0,0,0,0.12)] transition-all duration-150 hover:brightness-95 active:scale-95 disabled:opacity-35"
                    >
                      <Send size={16} />
                    </button>
                  )}
                </div>
              </div>
            </div>
            {attachments.some((item) => item.status === 'failed') ? (
              <p role="alert" className="mt-1 px-1 text-[12px] leading-4 text-danger">
                {attachments.find((item) => item.status === 'failed')?.error ??
                  '有附件导入失败，请移除后再发送'}
              </p>
            ) : null}
            {attachmentDraft.error ? (
              <p role="alert" className="mt-1 px-1 text-[12px] leading-4 text-danger">
                {attachmentDraft.error}
              </p>
            ) : null}
            {aiMode === 'copilot' ? (
              <p className="mt-1 px-1 text-[11px] leading-4 text-muted" data-model-notice>
                {copilotNotice}
              </p>
            ) : null}
          </div>
        </>
      )}
    </div>
  )
}
