import { countOnlyDraft } from '../../../shared/copilot-query'
import { create } from 'zustand'
import { attachmentKey } from '../lib/draft-files'
import type {
  AttachmentMeta,
  AiApprovalGrantLevel,
  AiApprovalRequest,
  AiApprovalRisk,
  AgentTaskScope,
  AiEvent,
  AiExpertRole,
  AiGovernancePolicy,
  AiMemorySummary,
  AiMode,
  AiModelActiveInput,
  AiModelKeyInput,
  AiModelSettingsView,
  AiProviderSaveInput,
  AiStatus,
  AiUsageSummary,
  AiWorkspaceContext,
  ApprovalOperationCategory,
  PersistedApprovalReceipt,
  RevokeApprovalGrantInput,
  SessionApprovalGrantView
} from '@shared/api'
import type { ApprovalCardItem } from '../components/ai/AgentApprovalCard'
import { applyAiWorkspaceAction, type AiWorkspaceRef } from '../lib/ai-workspace'
import { defaultChartSpec, isChartIntent } from '../lib/chart-data'
import { extractSqlSuggestion } from '../lib/sql-suggestion'
import { CopilotReadTurn, isQueryComplaint } from '../lib/copilot-read'
import { useConnectionStore } from './connection.store'
import { useWorkspaceStore } from './workspace.store'

export interface AiToolNote {
  id: string
  title: string
  status: string
}

/** Copilot 只读建议自动执行后的结果摘要。 */
export interface AiAutoRun {
  tabTitle: string
  rowCount: number | null
  durationMs: number | null
  error: string | null
  /** 已自动切换为图表视图 */
  chart?: boolean
  /** 正在写入工作区并执行 */
  running?: boolean
}

export interface AiMessage {
  reviewOnly?: boolean
  interrupted?: boolean
  id: string
  role: 'user' | 'assistant'
  text: string
  thought: string
  /** 消息创建时间；旧持久化数据可能为空 */
  at?: string
  tools: AiToolNote[]
  /** Copilot 发起时的目标连接，用于校验应用目标 */
  connectionId?: string
  /** Copilot 本次上下文类型；非 SQL 上下文不解析 SQL 建议、不自动执行 */
  contextKind?: AiWorkspaceContext['kind']
  suggestion: { sql: string } | null
  /** 只读建议已自动写入并执行 */
  autoRan?: AiAutoRun
  /** Agent 工具结果落到的工区 Tab */
  workspaces?: AiWorkspaceRef[]
  /** 本次助手回复对应的 Agent 任务编号；用于在回复流内展示任务进度 */
  taskId?: string
  /** 本次提问携带的附件名（仅用于展示，不含内容） */
  attachments?: string[]
  /** 144 对话内风险审批卡片（挂起与终态回执；持久化前裁剪为脱敏最小终态回执） */
  approvals?: ApprovalCardItem[]
}

// Only the active turn may continue. Neither rows nor retry state enter persisted chat history.
let readTurn: CopilotReadTurn | undefined
let clarificationTurn: CopilotReadTurn | undefined

async function finishCopilotRead(turn: CopilotReadTurn, sql: string | null): Promise<void> {
  const id = turn.messageId
  const current = () => {
    const state = useAiStore.getState()
    return readTurn === turn && !state.cancelled.copilot && state.sessions.copilot === turn.sessionId &&
      state.messages.copilot.at(-1)?.id === id
  }
  const update = (patch: Partial<AiMessage>, waiting = false, notice: string | null = null) => {
    if (!current()) return
    useAiStore.setState(state => ({
      streaming: {...state.streaming, copilot: waiting},
      notice,
      messages: {...state.messages, copilot: state.messages.copilot.map(message =>
        message.id === id ? {...message,...patch} : message)}
    }))
    if (!waiting) {
      readTurn = undefined
      schedulePersist(useAiStore.getState().messages)
    }
  }
  const stop = (text: string) => update({text, autoRan:undefined, suggestion:null})
  const sameTarget = () => {
    const workspace = useWorkspaceStore.getState()
    const active = workspace.tabs.find(tab => tab.id === workspace.activeId)
    const connection = useConnectionStore.getState().items.find(item => item.id === turn.connectionId)
    return current() && connection?.updatedAt === turn.revision && active?.kind === 'sql' &&
      active.connectionId === turn.connectionId && active.id === turn.tabId && active.sql === turn.editor &&
      !active.running && !active.paging && !active.pendingWrite
  }
  const continueQuery = async (reason: 'schema' | 'error', error?: string) => {
    if (!sameTarget()) return stop('工作区已变化，已停止自动复验。')
    turn.pending = false
    turn.draft = ''
    turn.relations = []
    update({text:'',autoRan:undefined,suggestion:null}, true, reason === 'schema'
      ? '正在核对字段，随后继续原查询。' : '查询报错，正在刷新字段并修正原查询。')
    try {
      await window.api.ai.copilot({text:turn.goal,context:{
        kind:'sql', connectionId:turn.connectionId, sql:sql ?? turn.editor, recheck:reason, error
      }})
    } catch (cause) {
      stop('无法继续复验。' + toMessage(cause))
    }
  }

  try {
    if (!sql) {
      const reply = turn.draft.trim()
      const clarification = reply.length <= 240 && /[？?]|请(?:明确|提供|确认|指定)|缺少|无法确定|不清楚/.test(reply) &&
        !/\x60{3}|[|]|已(?:查到|执行|找到)|\d+\s*(?:条|笔|行|元)|\n\s*\d+[.、]/.test(reply)
      if (clarification) {
        if (!turn.attachments && sameTarget()) clarificationTurn = turn
        return stop(reply)
      }
      if (turn.canRequestSql()) return await continueQuery('schema')
      return stop('没有取得可执行的只读查询，未得到业务数据。请确认目标表和关联条件。')
    }
    const action = turn.next(sql)
    if (action === 'stop') return stop('字段核对或纠错没有进展，原查询未完成。请核对目标表和关联字段。')
    if (turn.needsRelation) return stop('未能从表结构确认关联，未执行查询。请确认两张表通过哪两个字段关联。')
    if (action === 'suggest' || !sameTarget()) return update({
      suggestion:{sql},autoRan:undefined,
      ...(turn.needsReceipt ? {text:action === 'suggest' ? '查询范围或语句需要确认，未自动执行。' : '工作区已变化，未自动执行。'} : {})
    })
    if (action === 'schema') return await continueQuery('schema')
    const workspace = useWorkspaceStore.getState()
    const tab = workspace.tabs.find(item => item.id === turn.tabId)
    if (!tab || tab.kind !== 'sql' || !['mysql','postgres'].includes(tab.dialect)) {
      return update({suggestion:{sql},autoRan:undefined})
    }
    const chart = isChartIntent(turn.goal)
    update({autoRan:{running:true,tabTitle:tab.title,rowCount:null,durationMs:null,error:null}},true)
    turn.editor = sql
    workspace.updateSql(tab.id,sql)
    await useWorkspaceStore.getState().run(tab.id)
    if (!current()) return
    const updated = useWorkspaceStore.getState().tabs.find(item => item.id === tab.id)
    if (!sameTarget() || !updated || updated.kind !== 'sql' || updated.connectionId !== turn.connectionId || updated.sql !== sql) {
      return stop('查询期间工作区已变化，请核对原标签页中的结果。')
    }
    if (updated.error && turn.repair(updated.error,sql)) return await continueQuery('error',updated.error)
    const error = updated.error || (updated.pendingWrite ? '需要写入确认，未自动执行' :
      updated.lastSql !== sql || !updated.result ? '未取得当前查询结果' : null)
    const result = error ? null : updated.result
    if (chart && result) useWorkspaceStore.getState().setChartSpec(tab.id, defaultChartSpec(result))
    const summary = turn.repaired ? '已修正并复验查询。' : turn.checkedSchema ? '已核对字段并完成查询。' : ''
    const receipt = result?.rows.length === 0 ? '当前筛选条件没有匹配记录。' : summary
    update({autoRan:{tabTitle:updated.title,rowCount:result?.rows.length ?? null,
      durationMs:result?.durationMs ?? null,error,chart:chart && !!result},suggestion:null,
      ...(error ? {text:'查询未完成。'} : turn.needsReceipt || receipt && !/说明|解释|思路/.test(turn.goal) ? {text:receipt} : {})})
  } catch (cause) {
    stop('查询未完成。' + toMessage(cause))
  }
}

export interface AiSendOptions {
  resume?: {taskId:string;planHash:string;scope:AgentTaskScope}
  context?: AiWorkspaceContext
  /** Agent 本次任务允许访问的连接 */
  scopeConnectionIds?: string[]
  /** 本次提问携带的附件 id */
  attachmentIds?: string[]
  /** 附件显示名，仅用于消息气泡 */
  attachmentNames?: string[]
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'AI 请求失败'
}

function emptyMessages(): Record<AiMode, AiMessage[]> {
  return { copilot: [], agent: [] }
}

function emptyStreaming(): Record<AiMode, boolean> {
  return { copilot: false, agent: false }
}

const HISTORY_KEY = 'ops.ai.history.v1'
const ROLE_KEY = 'ops-ai-role'

function readStoredRole(): AiExpertRole {
  try {
    const value = window.localStorage.getItem(ROLE_KEY)
    return value === 'dba' || value === 'host' || value === 'inspection' ? value : 'general'
  } catch {
    return 'general'
  }
}
const MAX_HISTORY_MESSAGES = 60
const MAX_MESSAGE_CHARS = 20000

let persistTimer: ReturnType<typeof setTimeout> | null = null
let approvalTimer: ReturnType<typeof setTimeout> | null = null
let hydrated = false
let initPromise: Promise<void> | null = null

/** 持久化前清洗审批条目（M144-7）：丢弃 pending 与大段脚本/diff/反馈原文，仅留最小脱敏终态回执。 */
export function sanitizeApprovalsForPersist(
  items: readonly ApprovalCardItem[] | undefined
): PersistedApprovalReceipt[] | undefined {
  if (!items || items.length === 0) return undefined
  const out: PersistedApprovalReceipt[] = []
  for (const item of items.slice(-20)) {
    if (item.kind === 'pending') continue
    if (item.kind === 'blocked') {
      out.push({
        approvalId: item.approvalId,
        title: item.title.slice(0, 120),
        ...(item.toolName ? { toolName: item.toolName } : {}),
        ...(item.category ? { category: item.category } : {}),
        finalRisk: 'critical',
        level: 'hard_blocked',
        ...(item.ruleId ? { ruleId: item.ruleId } : {}),
        resolvedAt: item.blockedAt
      })
    } else {
      out.push({
        approvalId: item.approvalId,
        title: item.title.slice(0, 120),
        ...(item.toolName ? { toolName: item.toolName } : {}),
        ...(item.category ? { category: item.category } : {}),
        finalRisk: item.finalRisk,
        level: item.level,
        ...(item.autoMatched ? { autoMatched: true } : {}),
        resolvedAt: item.resolvedAt
      })
    }
  }
  return out.length > 0 ? out : undefined
}

function restorePersistedApprovals(raw: unknown): ApprovalCardItem[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const validLevels = new Set<AiApprovalGrantLevel>([
    'once',
    'session',
    'denied',
    'timeout',
    'revise',
    'hard_blocked'
  ])
  const validRisks = new Set<AiApprovalRisk>(['low', 'medium', 'high', 'critical'])
  const out: ApprovalCardItem[] = []
  for (const entry of raw.slice(-20)) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    if (typeof item.approvalId !== 'string' || typeof item.title !== 'string') continue
    const level = item.level as AiApprovalGrantLevel
    const finalRisk = item.finalRisk as AiApprovalRisk
    if (!validLevels.has(level) || !validRisks.has(finalRisk)) continue
    const at = typeof item.resolvedAt === 'number' ? item.resolvedAt : Date.now()
    if (level === 'hard_blocked') {
      out.push({
        kind: 'blocked',
        approvalId: item.approvalId,
        title: item.title.slice(0, 120),
        ...(typeof item.toolName === 'string' ? { toolName: item.toolName } : {}),
        ...(typeof item.category === 'string' ? { category: item.category as ApprovalOperationCategory } : {}),
        ...(typeof item.ruleId === 'string' ? { ruleId: item.ruleId } : {}),
        blockedAt: at
      })
    } else {
      out.push({
        kind: 'resolved',
        approvalId: item.approvalId,
        title: item.title.slice(0, 120),
        ...(typeof item.toolName === 'string' ? { toolName: item.toolName } : {}),
        ...(typeof item.category === 'string' ? { category: item.category as ApprovalOperationCategory } : {}),
        finalRisk,
        level,
        ...(item.autoMatched === true ? { autoMatched: true } : {}),
        resolvedAt: at
      })
    }
  }
  return out.length > 0 ? out : undefined
}

function trimMessages(messages: AiMessage[]): AiMessage[] {
  return messages.slice(-MAX_HISTORY_MESSAGES).map((message) => {
    const persistedApprovals = sanitizeApprovalsForPersist(message.approvals)
    return {
      ...message,
      text: message.text.slice(0, MAX_MESSAGE_CHARS),
      thought: message.thought.slice(0, 4000),
      tools: message.tools.slice(-20),
      approvals: persistedApprovals as unknown as ApprovalCardItem[] | undefined
    }
  })
}

function schedulePersist(messages: Record<AiMode, AiMessage[]>): void {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    try {
      localStorage.setItem(
        HISTORY_KEY,
        JSON.stringify({
          version: 1,
          copilot: trimMessages(messages.copilot),
          agent: trimMessages(messages.agent)
        })
      )
    } catch {
      // 容量不足时放弃本次写入，不影响对话
    }
  }, 300)
}

function normalizeList(value: unknown): AiMessage[] | null {
  if (!Array.isArray(value)) return null
  const items: AiMessage[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    if (item.role !== 'user' && item.role !== 'assistant') continue
    items.push({
      id: typeof item.id === 'string' ? item.id : crypto.randomUUID(),
      role: item.role,
      text: typeof item.text === 'string' ? item.text : '',
      thought: typeof item.thought === 'string' ? item.thought : '',
      at: typeof item.at === 'string' ? item.at : undefined,
      tools: Array.isArray(item.tools)
        ? item.tools.filter(
            (tool): tool is AiToolNote =>
              Boolean(tool) &&
              typeof tool === 'object' &&
              typeof (tool as AiToolNote).id === 'string' &&
              typeof (tool as AiToolNote).title === 'string'
          )
        : [],
      connectionId: typeof item.connectionId === 'string' ? item.connectionId : undefined,
      taskId: typeof item.taskId === 'string' ? item.taskId : undefined,
      interrupted: item.interrupted === true,
      approvals: restorePersistedApprovals(item.approvals),
      suggestion: null
    })
  }
  return items
}

function loadHistory(): Record<AiMode, AiMessage[]> | null {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as Record<string, unknown>
    if (data.version !== 1) return null
    const copilot = normalizeList(data.copilot)
    const agent = normalizeList(data.agent)
    if (!copilot || !agent) return null
    return { copilot, agent }
  } catch {
    return null
  }
}

function clearHistory(): void {
  try {
    localStorage.removeItem(HISTORY_KEY)
  } catch {
    // 忽略存储异常
  }
}

function assistantMessage(
  connectionId?: string,
  contextKind?: AiWorkspaceContext['kind']
): AiMessage {
  return {
    id: crypto.randomUUID(),
    role: 'assistant',
    text: '',
    thought: '',
    at: new Date().toISOString(),
    tools: [],
    connectionId,
    ...(contextKind ? { contextKind } : {}),
    suggestion: null
  }
}

let subscribed = false

interface AiState {
  taskScope: AgentTaskScope
  taskEpoch: number
  setTaskScope: (scope:AgentTaskScope) => void
  handoff: (scope:AgentTaskScope,text:string) => boolean
  status: AiStatus | null
  /** 仅在内存中保留草稿，收起面板后仍可继续编辑，不写入会话历史。 */
  draftFiles: Record<string, AttachmentMeta[]>
  drafts: Record<AiMode, string>
  setDraft: (mode: AiMode, text: string) => void
  sessions: Record<AiMode, string | null>
  messages: Record<AiMode, AiMessage[]>
  streaming: Record<AiMode, boolean>
  /** 用户主动停止后，不把部分回复当作完整建议 */
  cancelled: Record<AiMode, boolean>
  approval: AiApprovalRequest | null
  /** 当前任务活跃「本次对话允许」授权（仅存内存态，永不写入 localStorage） */
  approvalGrants: SessionApprovalGrantView[]
  starting: boolean
  error: string | null
  /** 轻量提示（例如图片被跳过/退回），不写入消息历史 */
  notice: string | null
  usage: AiUsageSummary | null
  policy: AiGovernancePolicy | null
  memory: AiMemorySummary | null
  governanceLoading: boolean
  governanceError: string | null
  /** 模型与提供商配置视图；设置页与状态卡共用 */
  modelSettings: AiModelSettingsView | null
  modelSettingsError: string | null
  /** Agent 专家角色；仅追加提示词 */
  role: AiExpertRole
  setNotice: (message: string | null) => void
  setRole: (role: AiExpertRole) => void
  init: () => Promise<void>
  refresh: () => Promise<void>
  setApiKey: (apiKey: string) => Promise<void>
  loadModelSettings: () => Promise<void>
  saveModelProvider: (input: AiProviderSaveInput) => Promise<void>
  removeModelProvider: (providerId: string) => Promise<void>
  setProviderKey: (input: AiModelKeyInput) => Promise<void>
  applyActiveModel: (input: AiModelActiveInput) => Promise<void>
  start: () => Promise<void>
  send: (mode: AiMode, text: string, options?: AiSendOptions) => Promise<void>
  respondApproval: (
    optionId: string | null,
    confirmedProd?: boolean,
    requestId?: string,
    revise?: boolean,
    reviseFeedback?: string
  ) => Promise<void>
  loadApprovalGrants: () => Promise<void>
  revokeApprovalGrant: (input: RevokeApprovalGrantInput) => Promise<void>
  cancel: (mode: AiMode) => Promise<void>
  dismissSuggestion: (mode: AiMode, messageId: string) => void
  loadGovernance: () => Promise<void>
  setPolicy: (input: AiGovernancePolicy) => Promise<void>
  clearMemory: () => Promise<void>
  handleEvent: (event: AiEvent) => void
}

function hasAgentDraft(state: AiState) {
  return !!(state.drafts.agent.trim() || state.draftFiles[attachmentKey('agent', state.taskEpoch)]?.length)
}

export const useAiStore = create<AiState>((set, get) => ({
  taskScope: {targets:[]},
  taskEpoch: 0,
  setTaskScope: taskScope => {
    if (!get().streaming.agent) set(state => ({taskScope,taskEpoch:state.taskEpoch+1}))
  },
  handoff: (taskScope,text) => {
    if (get().streaming.agent || get().starting || hasAgentDraft(get())) return false
    set(state => ({taskScope,taskEpoch:state.taskEpoch+1,drafts:{...state.drafts,agent:text}}))
    return true
  },
  status: null,
  draftFiles: {},
  drafts: { copilot: '', agent: '' },
  setDraft: (mode, text) => set((state) => ({ drafts: { ...state.drafts, [mode]: text } })),
  sessions: { copilot: null, agent: null },
  messages: emptyMessages(),
  streaming: emptyStreaming(),
  cancelled: { copilot: false, agent: false },
  approval: null,
  approvalGrants: [],
  starting: false,
  error: null,
  notice: null,
  usage: null,
  policy: null,
  memory: null,
  governanceLoading: false,
  governanceError: null,
  modelSettings: null,
  modelSettingsError: null,
  role: readStoredRole(),

  setNotice: (message) => set({ notice: message }),

  setRole: (role) => {
    set({ role })
    try {
      window.localStorage.setItem(ROLE_KEY, role)
    } catch {
      // 本地存储不可用时仅本次会话生效
    }
  },

  init: async () => {
    if (initPromise) return initPromise
    initPromise = (async () => {
      if (!subscribed) {
        subscribed = true
        window.api.ai.onEvent((event) => get().handleEvent(event))
      }
      if (!hydrated) {
        hydrated = true
        const saved = loadHistory()
        if (saved) set({ messages: saved })
      }
      await get().refresh()
      try {
        set({ usage: await window.api.ai.usage() })
      } catch {
        // 用量读取失败不影响对话
      }
      void get().loadModelSettings()
      const status = get().status
      if (status?.configured && status.state !== 'ready') {
        await get().start()
      }
    })().finally(() => {
      initPromise = null
    })
    return initPromise
  },

  refresh: async () => {
    try {
      set({ status: await window.api.ai.status() })
    } catch (error) {
      set({ error: toMessage(error) })
    }
  },

  setApiKey: async (apiKey) => {
    set({
      error: null,
      starting: true,
      streaming: emptyStreaming(),
      cancelled: { copilot: false, agent: false },
      approval: null
    })
    try {
      const status = await window.api.ai.setApiKey({ apiKey })
      clearHistory()
      // setApiKey 内部会停止旧引擎；先复位 starting，否则 start() 会被防重入拦截
      set({
        status,
        messages: emptyMessages(),
        taskScope:{targets:[]}, taskEpoch:get().taskEpoch+1,
        sessions: { copilot: null, agent: null },
        starting: false
      })
      await get().start()
      void get().loadModelSettings()
    } catch (error) {
      set({ error: toMessage(error), starting: false })
    }
  },

  loadModelSettings: async () => {
    try {
      set({ modelSettings: await window.api.ai.models(), modelSettingsError: null })
    } catch (error) {
      set({ modelSettingsError: toMessage(error) })
    }
  },

  saveModelProvider: async (input) => {
    const view = await window.api.ai.saveProvider(input)
    set({ modelSettings: view })
    await get().refresh()
  },

  removeModelProvider: async (providerId) => {
    const view = await window.api.ai.removeProvider({ providerId })
    set({ modelSettings: view })
    await get().refresh()
  },

  setProviderKey: async (input) => {
    const view = await window.api.ai.setModelKey(input)
    set({ modelSettings: view })
    await get().refresh()
  },

  applyActiveModel: async (input) => {
    const status = await window.api.ai.setActiveModel(input)
    // 切换模型后旧会话不再恢复：清空显示历史，下一次提问按新配置启动
    clearHistory()
    set({
      status,
      taskScope:{targets:[]}, taskEpoch:get().taskEpoch+1,
      sessions: { copilot: null, agent: null },
      messages: emptyMessages(),
      streaming: emptyStreaming(),
      approval: null,
      error: null
    })
    await get().loadModelSettings()
  },

  start: async () => {
    if (get().starting) return
    const sessions = get().sessions
    if (get().status?.state === 'ready' && sessions.agent && sessions.copilot) return
    set({ starting: true, error: null })
    try {
      const result = await window.api.ai.start()
      set({
        ...(sessions.agent && sessions.agent !== result.sessionId ?
          {taskScope:{targets:[]},taskEpoch:get().taskEpoch+1,approvalGrants:[]} : {}),
        sessions: { copilot: result.copilotSessionId, agent: result.sessionId },
        starting: false
      })
      void get().loadApprovalGrants()
      await get().refresh()
    } catch (error) {
      set({ error: toMessage(error), starting: false })
      await get().refresh()
    }
  },

  send: async (mode, text, options) => {
    const content = text.trim()
    // 纯图片/附件消息允许不带文字（040 P4）；无文本且无附件时仍拒绝空消息
    const hasAttachments = (options?.attachmentIds?.length ?? 0) > 0
    if ((!content && !hasAttachments) || get().streaming[mode]) return

    const epoch = get().taskEpoch
    let sessionId = get().sessions[mode]
    if (!sessionId) {
      await get().start()
      sessionId = get().sessions[mode]
    }
    if (!sessionId) return

    if (mode === 'agent') {
      if (epoch !== get().taskEpoch || get().streaming.agent) return
      if (options?.scopeConnectionIds) {
        if (hasAgentDraft(get())) return set({error:'请先处理 Agent 中的草稿，再切换任务范围'})
        const targets = []
        for (const id of new Set(options.scopeConnectionIds)) {
          const target = useConnectionStore.getState().items.find(c => c.id === id)
          if (!target) return set({error:'连接不存在，请刷新后重试'})
          targets.push({id,updatedAt:target.updatedAt})
        }
        get().setTaskScope({targets})
      }
    }
    const taskScope = options?.resume?.scope ?? get().taskScope
    const context = options?.context
    const reply =
      mode === 'copilot'
        ? assistantMessage(
            !context || context.kind === 'sql' ? context?.connectionId : undefined,
            context?.kind
          )
        : assistantMessage()
    if (mode === 'agent' && /只审稿|只审核|只看方案|先审稿|方案.{0,6}(?:我审核|我审阅)|确认方案，暂不执行/.test(content)) {
      reply.reviewOnly = true
    }
    set((state) => {
      const messages = [...state.messages[mode]]
      messages.push({
        id: crypto.randomUUID(),
        role: 'user',
        text: content,
        thought: '',
        at: new Date().toISOString(),
        tools: [],
        suggestion: null,
        ...(options?.attachmentNames?.length ? { attachments: options.attachmentNames } : {})
      })
      messages.push(reply)
      return {
        messages: { ...state.messages, [mode]: messages },
        streaming: { ...state.streaming, [mode]: true },
        cancelled: { ...state.cancelled, [mode]: false },
        error: null,
        notice: null
      }
    })
    schedulePersist(get().messages)

    try {
      if (mode === 'copilot') {
        readTurn = undefined
        const previous = clarificationTurn
        clarificationTurn = undefined
        let request = content
        const count = (!context || context.kind === 'sql') && !hasAttachments && countOnlyDraft(content)
        if (count) {
          get().handleEvent({type:'delta',mode,sessionId,text:'```sql\n'+count+'\n```'})
          get().handleEvent({type:'done',mode,sessionId,stopReason:'end_turn'})
          return
        }
        if (context?.kind === 'sql') {
          if (isQueryComplaint(content) && !context.error && !hasAttachments) {
            get().handleEvent({type:'delta',mode,sessionId,text:'当前标签页没有报错记录。是执行时报错，还是查出的数据不符合预期？如果是后者，请告诉我哪一项不对。'})
            get().handleEvent({type:'done',mode,sessionId,stopReason:'end_turn'})
            return
          }
          const workspace = useWorkspaceStore.getState()
          const connection = useConnectionStore.getState().items.find(item => item.id === context.connectionId)
          if (connection && workspace.activeId) {
            if (previous && !hasAttachments && previous.sessionId === sessionId &&
                previous.messageId === get().messages.copilot.at(-3)?.id &&
                previous.connectionId === connection.id && previous.revision === connection.updatedAt &&
                previous.tabId === workspace.activeId && previous.editor === (context.sql ?? '') &&
                /^(?:是|指的是|我要的是|查的是)?[\w一-鿿]{1,16}(?:用户|账号|账户)[。！]?$/.test(content) &&
                /用户|名单|账号|账户/.test(previous.goal) && !previous.goal.includes('\n补充')) {
              request = previous.goal + '\n补充条件为' + content
            }
            readTurn = new CopilotReadTurn(reply.id,sessionId,request,connection.id,connection.updatedAt,
              workspace.activeId,context.sql ?? '',hasAttachments)
          }
        }
        await window.api.ai.copilot({
          text: request,
          context,
          attachmentIds: options?.attachmentIds
        })
      } else {
        const result = await window.api.ai.prompt({
          sessionId,
          ...(options?.resume && {resume:{taskId:options.resume.taskId,planHash:options.resume.planHash,confirmed:true as const}}),
          text: content,
          scopeConnectionIds: taskScope.targets.map(t => t.id),
          taskScope,
          attachmentIds: options?.attachmentIds,
          role: get().role
        })
        if (result?.taskId) {
          // 绑定到本次助手回复，任务进度块随该回复展示，不悬在对话头部
          set((state) => ({
            messages: {
              ...state.messages,
              agent: state.messages.agent.map((message) =>
                message.id === reply.id ? { ...message, taskId: result.taskId } : message
              )
            }
          }))
          schedulePersist(get().messages)
        }
      }
    } catch (error) {
      set((state) => ({
        error: toMessage(error),
        streaming: { ...state.streaming, [mode]: false }
      }))
    }
  },

  respondApproval: async (optionId, confirmedProd, requestId, revise, reviseFeedback) => {
    const approval = get().approval
    if (!approval || (requestId && approval.id !== requestId)) return
    try {
      await window.api.ai.approval({
        id: approval.id,
        optionId,
        ...(revise && optionId === null ? { revise: true } : {}),
        ...(revise && optionId === null && reviseFeedback?.trim()
          ? { reviseFeedback: reviseFeedback.trim() }
          : {}),
        ...(confirmedProd ? { confirmedProd: true } : {})
      })
    } catch (error) {
      const message = toMessage(error)
      if (get().approval?.id !== approval.id) return
      // 超时后引擎已清理请求：清空卡片且不误报；生产确认失败时保留卡片供重新确认
      if (message.includes('不存在或已过期')) {
        if (approvalTimer) clearTimeout(approvalTimer)
        approvalTimer = null
        set({ approval: null })
        return
      }
      set({ error: message })
      throw error
    }
    if (get().approval?.id !== approval.id) return
    if (approvalTimer) clearTimeout(approvalTimer)
    approvalTimer = null
    set({ approval: null })
  },

  loadApprovalGrants: async () => {
    try {
      const grants = await window.api.ai.listApprovalGrants()
      set({ approvalGrants: grants })
    } catch {
      // 忽略启动早期查询异常
    }
  },

  revokeApprovalGrant: async (input) => {
    try {
      const res = await window.api.ai.revokeApprovalGrant(input)
      set({ approvalGrants: res.grants })
    } catch (error) {
      set({ error: toMessage(error) })
    }
  },

  cancel: async (mode) => {
    const sessionId = get().sessions[mode]
    if (!sessionId) return
    if (mode === 'copilot') readTurn = undefined
    if (mode === 'agent' && get().approval) await get().respondApproval(null)
    set((state) => ({ cancelled: { ...state.cancelled, [mode]: true }, messages: { ...state.messages, [mode]: state.messages[mode].map((message, index, items) => index === items.length - 1 && message.role === 'assistant' ? { ...message, interrupted: true } : message) } }))
    try {
      await window.api.ai.cancel({ sessionId })
    } finally {
      set((state) => ({ streaming: { ...state.streaming, [mode]: false },notice:null }))
    }
  },

  dismissSuggestion: (mode, messageId) => {
    set((state) => ({
      messages: {
        ...state.messages,
        [mode]: state.messages[mode].map((message) =>
          message.id === messageId ? { ...message, suggestion: null } : message
        )
      }
    }))
    schedulePersist(get().messages)
  },

  loadGovernance: async () => {
    set({ governanceLoading: true, governanceError: null })
    try {
      const [policy, memory] = await Promise.all([
        window.api.ai.policy(),
        window.api.ai.memory()
      ])
      set({ policy, memory, governanceLoading: false })
    } catch (error) {
      set({ governanceError: toMessage(error), governanceLoading: false })
    }
  },

  setPolicy: async (input) => {
    set({ governanceLoading: true, governanceError: null })
    try {
      const policy = await window.api.ai.setPolicy(input)
      set({ policy, governanceLoading: false })
    } catch (error) {
      set({ governanceError: toMessage(error), governanceLoading: false })
      // 失败时重新读取，避免界面停留在未生效的状态
      await get().loadGovernance()
    }
  },

  clearMemory: async () => {
    set({ governanceLoading: true, governanceError: null })
    try {
      await window.api.ai.clearMemory()
      const memory = await window.api.ai.memory()
      set({ memory, governanceLoading: false })
    } catch (error) {
      set({ governanceError: toMessage(error), governanceLoading: false })
    }
  },

  handleEvent: (event) => {
    if (event.type === 'copilot_relations') {
      if (readTurn && readTurn.sessionId === event.sessionId && readTurn.connectionId === event.connectionId) {
        readTurn.relations = event.relations
      }
      return
    }
    if (event.type === 'status') {
      set({ status: event.status })
      if (event.status.state === 'error') {
        set({ error: event.status.error, approval: null })
      }
      return
    }

    if (event.type === 'usage') {
      set({ usage: event.usage })
      return
    }

    if (event.type === 'notice') {
      set({ notice: event.message })
      return
    }

    if (event.type === 'error') {
      if (!event.mode || event.mode === 'copilot') readTurn = undefined
      if (event.mode !== 'copilot') {
        if (approvalTimer) clearTimeout(approvalTimer)
        approvalTimer = null
      }
      set((state) => ({
        error: event.message,
        notice: null,
        approval: event.mode === 'copilot' ? state.approval : null,
        streaming: event.mode
          ? { ...state.streaming, [event.mode]: false }
          : emptyStreaming()
      }))
      return
    }

    if (event.type === 'done') {
      if (event.mode !== 'copilot') {
        if (approvalTimer) clearTimeout(approvalTimer)
        approvalTimer = null
      }
      if (event.mode === 'copilot') {
        const state = get()
        if (event.sessionId !== state.sessions.copilot) return
        const last = state.messages.copilot.at(-1)
        const turn = readTurn
        if (turn?.pending || !state.streaming.copilot) return
        if (event.stopReason === 'end_turn' && !state.cancelled.copilot &&
            last?.role === 'assistant' && !last.suggestion && (!last.contextKind || last.contextKind === 'sql')) {
          const buffered = turn?.needsReceipt && turn.messageId === last.id
          const body = buffered ? turn.draft : last.text
          const suggestion = extractSqlSuggestion(body)
          if (turn && buffered && (!suggestion || (body.match(/```sql\s*\n/gi)?.length ?? 0) !== 1)) {
            turn.pending = true
            void finishCopilotRead(turn,null)
            return
          }
          if (suggestion && turn && turn.messageId === last.id && turn.connectionId === last.connectionId &&
              (body.match(/```sql\s*\n/gi)?.length ?? 0) === 1) {
            turn.pending = true
            void finishCopilotRead(turn,suggestion.sql)
            return
          }
          if (suggestion) {
            set({messages:{...state.messages,copilot:state.messages.copilot.map(message =>
              message.id === last.id ? {...message,suggestion} : message)}})
          }
        }
        if (turn?.needsReceipt && last?.id === turn.messageId && event.stopReason !== 'end_turn') {
          set({ messages: {...state.messages, copilot: state.messages.copilot.map(message =>
            message.id === last.id ? {...message,text:'回复中断，未取得查询结果。',interrupted:true} : message)} })
        }
        readTurn = undefined
      }
      set(state => ({
        streaming: {...state.streaming,[event.mode]:false},
        cancelled: {...state.cancelled,[event.mode]:false},
        approval: event.mode === 'copilot' ? state.approval : null,
        notice:null
      }))
      schedulePersist(get().messages)
      return
    }

    if (event.type === 'workspace') {
      void applyAiWorkspaceAction(event.action).then((ref) => {
        if (!ref) return
        set((state) => {
          const messages = [...state.messages[event.mode]]
          let last = messages[messages.length - 1]
          if (!last || last.role !== 'assistant') {
            last = assistantMessage()
            messages.push(last)
          }
          messages[messages.length - 1] = {
            ...last,
            workspaces: [...(last.workspaces ?? []), ref]
          }
          return { messages: { ...state.messages, [event.mode]: messages } }
        })
        schedulePersist(get().messages)
      })
      return
    }

    if (event.type === 'approval') {
      if (event.mode !== 'agent' || get().approval?.id === event.request.id) return
      if (approvalTimer) clearTimeout(approvalTimer)
      approvalTimer = setTimeout(() => {
        approvalTimer = null
        set({ approval: null })
      }, event.request.expiresAt ? Math.max(0,event.request.expiresAt-Date.now()) : 60_000)
      set((state) => {
        const messages = [...state.messages.agent]
        let last = messages[messages.length - 1]
        if (!last || last.role !== 'assistant') {
          last = assistantMessage()
          messages.push(last)
        }
        const existing = last.approvals ?? []
        const nextApprovals: ApprovalCardItem[] = existing.some((a) => a.approvalId === event.request.id)
          ? existing
          : [...existing, { kind: 'pending', approvalId: event.request.id, request: event.request }]
        messages[messages.length - 1] = { ...last, approvals: nextApprovals }
        return {
          approval: event.request,
          messages: { ...state.messages, agent: messages }
        }
      })
      return
    }

    if (event.type === 'approval_resolved') {
      if (get().approval?.id === event.approvalId) {
        if (approvalTimer) clearTimeout(approvalTimer)
        approvalTimer = null
      }
      set((state) => {
        let updated = false
        const messages = state.messages.agent.map((message) => {
          if (!message.approvals?.some((item) => item.approvalId === event.approvalId)) return message
          updated = true
          return {
            ...message,
            approvals: message.approvals.map((item): ApprovalCardItem =>
              item.approvalId === event.approvalId
                ? {
                    kind: 'resolved',
                    approvalId: event.approvalId,
                    title: event.title,
                    toolName: event.toolName,
                    category: event.category,
                    finalRisk: event.finalRisk,
                    level: event.level,
                    ...(event.autoMatched ? { autoMatched: true } : {}),
                    ...(event.grantId ? { grantId: event.grantId } : {}),
                    ...(event.hitCount !== undefined ? { hitCount: event.hitCount } : {}),
                    ...(event.maxHits !== undefined ? { maxHits: event.maxHits } : {}),
                    ...(event.reviseFeedback ? { reviseFeedback: event.reviseFeedback } : {}),
                    resolvedAt: event.resolvedAt
                  }
                : item
            )
          }
        })
        if (!updated) {
          const next = [...messages]
          let last = next[next.length - 1]
          if (!last || last.role !== 'assistant') {
            last = assistantMessage()
            next.push(last)
          }
          const receipt: ApprovalCardItem = {
            kind: 'resolved',
            approvalId: event.approvalId,
            title: event.title,
            toolName: event.toolName,
            category: event.category,
            finalRisk: event.finalRisk,
            level: event.level,
            ...(event.autoMatched ? { autoMatched: true } : {}),
            ...(event.grantId ? { grantId: event.grantId } : {}),
            ...(event.hitCount !== undefined ? { hitCount: event.hitCount } : {}),
            ...(event.maxHits !== undefined ? { maxHits: event.maxHits } : {}),
            ...(event.reviseFeedback ? { reviseFeedback: event.reviseFeedback } : {}),
            resolvedAt: event.resolvedAt
          }
          next[next.length - 1] = { ...last, approvals: [...(last.approvals ?? []), receipt] }
          return {
            approval: state.approval?.id === event.approvalId ? null : state.approval,
            messages: { ...state.messages, agent: next }
          }
        }
        return {
          approval: state.approval?.id === event.approvalId ? null : state.approval,
          messages: { ...state.messages, agent: messages }
        }
      })
      schedulePersist(get().messages)
      return
    }

    if (event.type === 'approval_blocked') {
      set((state) => {
        const messages = [...state.messages.agent]
        let last = messages[messages.length - 1]
        if (!last || last.role !== 'assistant') {
          last = assistantMessage()
          messages.push(last)
        }
        const blockedItem: ApprovalCardItem = {
          kind: 'blocked',
          approvalId: `blocked-${event.blockedAt}-${Math.random().toString(36).slice(2, 8)}`,
          title: event.title,
          toolName: event.toolName,
          category: event.category,
          ruleId: event.ruleId,
          reason: event.reason,
          ...(event.saferAlternatives ? { saferAlternatives: event.saferAlternatives } : {}),
          blockedAt: event.blockedAt
        }
        messages[messages.length - 1] = {
          ...last,
          approvals: [...(last.approvals ?? []), blockedItem]
        }
        return { messages: { ...state.messages, agent: messages } }
      })
      schedulePersist(get().messages)
      return
    }

    if (event.type === 'approval_grants') {
      set({ approvalGrants: event.grants })
      return
    }

    if (event.mode === 'copilot') {
      const state = get()
      if (event.sessionId !== state.sessions.copilot || state.cancelled.copilot || !state.streaming.copilot) return
      if (event.type === 'delta' && readTurn?.needsReceipt && readTurn.messageId === state.messages.copilot.at(-1)?.id) {
        if (!readTurn.pending) readTurn.draft += event.text
        return
      }
    }
    set((state) => {
      const messages = [...state.messages[event.mode]]
      let last = messages[messages.length - 1]
      if (!last || last.role !== 'assistant') {
        last = assistantMessage()
        messages.push(last)
      }

      if (event.type === 'revision') {
        messages[messages.length - 1] = { ...last, text: event.text, thought: '' }
      } else if (event.type === 'delta' || event.type === 'thought') {
        messages[messages.length - 1] =
          event.type === 'delta'
            ? { ...last, text: last.text + event.text }
            : { ...last, thought: last.thought + event.text }
      } else {
        const tools = [...last.tools]
        const index = tools.findIndex((tool) => tool.id === event.toolCallId)
        const note = { id: event.toolCallId, title: event.title, status: event.status }
        if (index >= 0) tools[index] = note
        else tools.push(note)
        messages[messages.length - 1] = { ...last, tools }
      }

      return { messages: { ...state.messages, [event.mode]: messages } }
    })
    schedulePersist(get().messages)
  }
}))
