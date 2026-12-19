import { create } from 'zustand'
import { attachmentKey } from '../lib/draft-files'
import type {
  AttachmentMeta,
  AiApprovalRequest,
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
  AiWorkspaceContext
} from '@shared/api'
import { applyAiWorkspaceAction, type AiWorkspaceRef } from '../lib/ai-workspace'
import { defaultChartSpec, isChartIntent } from '../lib/chart-data'
import {
  extractSqlSuggestion,
  isExplainIntent,
  isReadOnlySuggestion
} from '../lib/sql-suggestion'
import { useConnectionStore } from './connection.store'
import { useUiStore } from './ui.store'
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
  /** 本次提问携带的附件名（仅用于展示，不含内容） */
  attachments?: string[]
}

interface AutoRunDraft {
  messageId: string
  connectionId: string
  sql: string
  chart: boolean
}

export interface AiSendOptions {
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

function trimMessages(messages: AiMessage[]): AiMessage[] {
  return messages.slice(-MAX_HISTORY_MESSAGES).map((message) => ({
    ...message,
    text: message.text.slice(0, MAX_MESSAGE_CHARS),
    thought: message.thought.slice(0, 4000),
    tools: message.tools.slice(-20)
  }))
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
      interrupted: item.interrupted === true,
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
  respondApproval: (optionId: string | null, confirmedProd?: boolean) => Promise<void>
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
          {taskScope:{targets:[]},taskEpoch:get().taskEpoch+1} : {}),
        sessions: { copilot: result.copilotSessionId, agent: result.sessionId },
        starting: false
      })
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
    const taskScope = get().taskScope
    const context = options?.context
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
      if (mode === 'copilot') {
        const isSqlContext = !context || context.kind === 'sql'
        messages.push(
          assistantMessage(isSqlContext ? context?.connectionId : undefined, context?.kind)
        )
      } else messages.push(assistantMessage())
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
        await window.api.ai.copilot({
          text: content,
          context,
          attachmentIds: options?.attachmentIds
        })
      } else {
        await window.api.ai.prompt({
          sessionId,
          text: content,
          scopeConnectionIds: taskScope.targets.map(t => t.id),
          taskScope,
          attachmentIds: options?.attachmentIds,
          role: get().role
        })
      }
    } catch (error) {
      set((state) => ({
        error: toMessage(error),
        streaming: { ...state.streaming, [mode]: false }
      }))
    }
  },

  respondApproval: async (optionId, confirmedProd) => {
    const approval = get().approval
    if (!approval) return
    try {
      await window.api.ai.approval({
        id: approval.id,
        optionId,
        ...(confirmedProd ? { confirmedProd: true } : {})
      })
    } catch (error) {
      const message = toMessage(error)
      // 超时后引擎已清理请求：清空卡片且不误报；生产确认失败时保留卡片供重新确认
      if (message.includes('不存在或已过期')) {
        if (approvalTimer) clearTimeout(approvalTimer)
        approvalTimer = null
        set({ approval: null })
        return
      }
      set({ error: message })
      return
    }
    if (approvalTimer) clearTimeout(approvalTimer)
    approvalTimer = null
    set({ approval: null })
  },

  cancel: async (mode) => {
    const sessionId = get().sessions[mode]
    if (!sessionId) return
    if (get().approval) await get().respondApproval(null)
    set((state) => ({ cancelled: { ...state.cancelled, [mode]: true }, messages: { ...state.messages, [mode]: state.messages[mode].map((message, index, items) => index === items.length - 1 && message.role === 'assistant' ? { ...message, interrupted: true } : message) } }))
    try {
      await window.api.ai.cancel({ sessionId })
    } finally {
      set((state) => ({ streaming: { ...state.streaming, [mode]: false } }))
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
      if (approvalTimer) clearTimeout(approvalTimer)
      approvalTimer = null
      set((state) => ({
        error: event.message,
        approval: null,
        streaming: event.mode
          ? { ...state.streaming, [event.mode]: false }
          : emptyStreaming()
      }))
      return
    }

    if (event.type === 'done') {
      if (approvalTimer) clearTimeout(approvalTimer)
      approvalTimer = null
      const pending: { draft: AutoRunDraft | null } = { draft: null }

      set((state) => {
        const streaming = { ...state.streaming, [event.mode]: false }
        const cancelled = { ...state.cancelled, [event.mode]: false }
        const messages = [...state.messages[event.mode]]

        if (event.mode === 'copilot' && !state.cancelled[event.mode]) {
          const last = messages[messages.length - 1]
          if (
            last &&
            last.role === 'assistant' &&
            !last.suggestion &&
            (last.contextKind === undefined || last.contextKind === 'sql')
          ) {
            const suggestion = extractSqlSuggestion(last.text)
            if (suggestion) {
              const userText =
                [...messages].reverse().find((message) => message.role === 'user')?.text ?? ''
              const canAutoRun =
                Boolean(last.connectionId) &&
                isReadOnlySuggestion(suggestion.sql) &&
                !isExplainIntent(userText)
              if (canAutoRun && last.connectionId) {
                pending.draft = {
                  messageId: last.id,
                  connectionId: last.connectionId,
                  sql: suggestion.sql,
                  chart: isChartIntent(userText)
                }
                messages[messages.length - 1] = {
                  ...last,
                  suggestion: null,
                  autoRan: {
                    tabTitle: '',
                    rowCount: null,
                    durationMs: null,
                    error: null,
                    running: true
                  }
                }
              } else {
                messages[messages.length - 1] = { ...last, suggestion }
              }
            }
          }
        }

        return {
          streaming,
          cancelled,
          approval: null,
          messages: { ...state.messages, [event.mode]: messages }
        }
      })
      schedulePersist(get().messages)

      const draft = pending.draft
      if (draft) {
        void (async () => {
          const fallbackSuggestion = (): void => {
            set((state) => ({
              messages: {
                ...state.messages,
                copilot: state.messages.copilot.map((message) =>
                  message.id === draft.messageId
                    ? { ...message, autoRan: undefined, suggestion: { sql: draft.sql } }
                    : message
                )
              }
            }))
            schedulePersist(get().messages)
          }

          try {
            const connections = useConnectionStore.getState()
            if (!connections.loaded) await connections.load()
            const connection = useConnectionStore
              .getState()
              .items.find((item) => item.id === draft.connectionId)
            if (!connection || (connection.type !== 'mysql' && connection.type !== 'postgres')) {
              fallbackSuggestion()
              return
            }

            useUiStore.getState().setView('workbench')
            const workspace = useWorkspaceStore.getState()
            workspace.openSqlTab(connection)
            const tab = useWorkspaceStore
              .getState()
              .tabs.find((item) => item.kind === 'sql' && item.connectionId === connection.id)
            if (!tab) {
              fallbackSuggestion()
              return
            }

            workspace.updateSql(tab.id, draft.sql)
            await useWorkspaceStore.getState().run(tab.id)
            const updated = useWorkspaceStore.getState().tabs.find((item) => item.id === tab.id)
            if (!updated || updated.kind !== 'sql') {
              fallbackSuggestion()
              return
            }

            const autoRan: AiAutoRun = {
              tabTitle: updated.title,
              rowCount: updated.result?.rows.length ?? null,
              durationMs: updated.result?.durationMs ?? null,
              error:
                updated.error ??
                (updated.pendingWrite ? '该语句需要写操作确认，请在 SQL 工作区处理' : null),
              chart: false
            }
            if (draft.chart && updated.result) {
              useWorkspaceStore.getState().setChartSpec(tab.id, defaultChartSpec(updated.result))
              autoRan.chart = true
            }
            set((state) => ({
              messages: {
                ...state.messages,
                copilot: state.messages.copilot.map((message) =>
                  message.id === draft.messageId
                    ? { ...message, autoRan, suggestion: null }
                    : message
                )
              }
            }))
            schedulePersist(get().messages)
          } catch {
            fallbackSuggestion()
          }
        })()
      }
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
      if (approvalTimer) clearTimeout(approvalTimer)
      approvalTimer = setTimeout(() => {
        approvalTimer = null
        set({ approval: null })
      }, 60_000)
      set({ approval: event.request })
      return
    }

    set((state) => {
      const messages = [...state.messages[event.mode]]
      let last = messages[messages.length - 1]
      if (!last || last.role !== 'assistant') {
        last = assistantMessage()
        messages.push(last)
      }

      if (event.type === 'delta' || event.type === 'thought') {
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
