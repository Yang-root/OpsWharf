import { create } from 'zustand'
import type {
  AiApprovalRequest,
  AiEvent,
  AiMode,
  AiStatus,
  AiWorkspaceContext
} from '@shared/api'
import { extractSqlSuggestion } from '../lib/sql-suggestion'

export interface AiToolNote {
  id: string
  title: string
  status: string
}

export interface AiMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  thought: string
  tools: AiToolNote[]
  /** Copilot 发起时的目标连接，用于校验应用目标 */
  connectionId?: string
  suggestion: { sql: string } | null
}

export interface AiSendOptions {
  context?: AiWorkspaceContext
  /** Agent 本次任务允许访问的连接 */
  scopeConnectionIds?: string[]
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

function assistantMessage(connectionId?: string): AiMessage {
  return {
    id: crypto.randomUUID(),
    role: 'assistant',
    text: '',
    thought: '',
    tools: [],
    connectionId,
    suggestion: null
  }
}

let subscribed = false

interface AiState {
  status: AiStatus | null
  sessions: Record<AiMode, string | null>
  messages: Record<AiMode, AiMessage[]>
  streaming: Record<AiMode, boolean>
  /** 用户主动停止后，不把部分回复当作完整建议 */
  cancelled: Record<AiMode, boolean>
  approval: AiApprovalRequest | null
  starting: boolean
  error: string | null
  init: () => Promise<void>
  refresh: () => Promise<void>
  setApiKey: (apiKey: string) => Promise<void>
  start: () => Promise<void>
  send: (mode: AiMode, text: string, options?: AiSendOptions) => Promise<void>
  respondApproval: (optionId: string | null) => Promise<void>
  cancel: (mode: AiMode) => Promise<void>
  dismissSuggestion: (mode: AiMode, messageId: string) => void
  handleEvent: (event: AiEvent) => void
}

export const useAiStore = create<AiState>((set, get) => ({
  status: null,
  sessions: { copilot: null, agent: null },
  messages: emptyMessages(),
  streaming: emptyStreaming(),
  cancelled: { copilot: false, agent: false },
  approval: null,
  starting: false,
  error: null,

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
    clearHistory()
    set({
      error: null,
      starting: true,
      messages: emptyMessages(),
      streaming: emptyStreaming(),
      cancelled: { copilot: false, agent: false },
      approval: null
    })
    try {
      const status = await window.api.ai.setApiKey({ apiKey })
      // setApiKey 内部会停止旧引擎；先复位 starting，否则 start() 会被防重入拦截
      set({
        status,
        sessions: { copilot: null, agent: null },
        starting: false
      })
      await get().start()
    } catch (error) {
      set({ error: toMessage(error), starting: false })
    }
  },

  start: async () => {
    if (get().starting) return
    const sessions = get().sessions
    if (get().status?.state === 'ready' && sessions.agent && sessions.copilot) return
    set({ starting: true, error: null })
    try {
      const result = await window.api.ai.start()
      set({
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
    if (!content || get().streaming[mode]) return

    let sessionId = get().sessions[mode]
    if (!sessionId) {
      await get().start()
      sessionId = get().sessions[mode]
    }
    if (!sessionId) return

    const context = options?.context
    set((state) => {
      const messages = [...state.messages[mode]]
      messages.push({
        id: crypto.randomUUID(),
        role: 'user',
        text: content,
        thought: '',
        tools: [],
        suggestion: null
      })
      if (mode === 'copilot') messages.push(assistantMessage(context?.connectionId))
      else messages.push(assistantMessage())
      return {
        messages: { ...state.messages, [mode]: messages },
        streaming: { ...state.streaming, [mode]: true },
        cancelled: { ...state.cancelled, [mode]: false },
        error: null
      }
    })
    schedulePersist(get().messages)

    try {
      if (mode === 'copilot') {
        await window.api.ai.copilot({ text: content, context })
      } else {
        await window.api.ai.prompt({
          sessionId,
          text: content,
          scopeConnectionIds: options?.scopeConnectionIds
        })
      }
    } catch (error) {
      set((state) => ({
        error: toMessage(error),
        streaming: { ...state.streaming, [mode]: false }
      }))
    }
  },

  respondApproval: async (optionId) => {
    const approval = get().approval
    if (!approval) return
    if (approvalTimer) clearTimeout(approvalTimer)
    approvalTimer = null
    set({ approval: null })
    try {
      await window.api.ai.approval({ id: approval.id, optionId })
    } catch (error) {
      const message = toMessage(error)
      // 超时后引擎已清理请求，避免误报
      if (!message.includes('不存在或已过期')) set({ error: message })
    }
  },

  cancel: async (mode) => {
    const sessionId = get().sessions[mode]
    if (!sessionId) return
    if (get().approval) await get().respondApproval(null)
    set((state) => ({ cancelled: { ...state.cancelled, [mode]: true } }))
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

  handleEvent: (event) => {
    if (event.type === 'status') {
      set({ status: event.status })
      if (event.status.state === 'error') {
        set({ error: event.status.error, approval: null })
      }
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
      set((state) => {
        const streaming = { ...state.streaming, [event.mode]: false }
        const cancelled = { ...state.cancelled, [event.mode]: false }
        const messages = [...state.messages[event.mode]]

        if (event.mode === 'copilot' && !state.cancelled[event.mode]) {
          const last = messages[messages.length - 1]
          if (last && last.role === 'assistant' && !last.suggestion) {
            const suggestion = extractSqlSuggestion(last.text)
            if (suggestion) {
              messages[messages.length - 1] = { ...last, suggestion }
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
