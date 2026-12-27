import { create } from 'zustand'
import type { AgentTaskDetail, AgentTaskEvent, AgentTaskEventPush } from '@shared/api'

export interface AgentTaskView {
  detail: AgentTaskDetail | null
  events: AgentTaskEvent[]
  loading: boolean
  error: string | null
  collapsed: boolean
  expandedStepId: string | null
}

function emptyView(patch: Partial<AgentTaskView> = {}): AgentTaskView {
  return {
    detail: null,
    events: [],
    loading: false,
    error: null,
    collapsed: false,
    expandedStepId: null,
    ...patch
  }
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '任务操作失败'
}

function mergeEvents(base: readonly AgentTaskEvent[], incoming: readonly AgentTaskEvent[]): AgentTaskEvent[] {
  const bySeq = new Map<number, AgentTaskEvent>()
  for (const event of base) bySeq.set(event.seq, event)
  for (const event of incoming) bySeq.set(event.seq, event)
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq)
}

function lastSeqOf(events: readonly AgentTaskEvent[]): number {
  return events.reduce((max, event) => Math.max(max, event.seq), 0)
}

// SQLite keeps up to 1,000 events. The IPC page size is 500, including during gap recovery.
async function readPages(taskId:string,afterSeq:number) {
  const rows:AgentTaskEvent[]=[]
  while (rows.length<1000) {
    const page=await window.api.agentTask.events({taskId,afterSeq,limit:500})
    rows.push(...page)
    const next=lastSeqOf(page)
    if (page.length<500 || next<=afterSeq) break
    afterSeq=next
  }
  return rows
}

/** 仅保留仍然存在的用户展开步骤；默认不自动展开步骤详情，保持进度卡片简洁。 */
function keepExpanded(detail: AgentTaskDetail, current: string | null): string | null {
  if (!current) return null
  const steps = detail.plan?.steps ?? []
  return steps.some((step) => step.id === current) ? current : null
}

let subscribed = false

function subscribe(): void {
  if (subscribed) return
  subscribed = true
  try {
    window.api.agentTask.onEvent((push) => useAgentTaskStore.getState().handleEvent(push))
  } catch {
    subscribed = false
  }
}

interface AgentTaskState {
  views: Record<string, AgentTaskView>
  /** 默认复用缓存，任务卡重新挂载时显式补齐未送达的事件。 */
  ensure: (taskId: string, options?: { catchUp: boolean }) => Promise<void>
  refresh: (taskId: string) => Promise<void>
  handleEvent: (push: AgentTaskEventPush) => void
  cancel: (taskId: string) => Promise<void>
  approve: (
    taskId: string,
    input: { approvalId: string; optionId: string | null; confirmedProd?: boolean }
  ) => Promise<void>
  retryStep: (taskId: string, stepId: string) => Promise<void>
  takeover: (taskId: string) => Promise<void>
  setCollapsed: (taskId: string, collapsed: boolean) => void
  toggleStep: (taskId: string, stepId: string) => void
  clearError: (taskId: string) => void
}

export const useAgentTaskStore = create<AgentTaskState>((set, get) => {
  const patch = (taskId: string, updater: (view: AgentTaskView) => AgentTaskView): void => {
    set((state) => {
      const current = state.views[taskId] ?? emptyView()
      return { views: { ...state.views, [taskId]: updater(current) } }
    })
  }

  const applyDetail = (taskId: string, detail: AgentTaskDetail, clearError = false): void => {
    patch(taskId, (view) => {
      const prevStatus = view.detail?.task.status
      const nextStatus = detail.task.status
      let collapsed = view.collapsed
      if (nextStatus === 'succeeded' && prevStatus !== 'succeeded') {
        // 任务完成时自动收起，保留摘要；用户之后仍可手动展开
        collapsed = true
      } else if (prevStatus === 'succeeded' && nextStatus !== 'succeeded') {
        collapsed = false
      }
      return {
        ...view,
        detail,
        collapsed,
        ...(clearError ? { error: null } : {}),
        expandedStepId: keepExpanded(detail, view.expandedStepId)
      }
    })
  }

  return {
    views: {},

    ensure: async (taskId, options) => {
      subscribe()
      const existing = get().views[taskId]
      if (existing?.loading) return
      if (existing?.detail && (!options?.catchUp ||
        ['succeeded','failed','manual_takeover','cancelled'].includes(existing.detail.task.status))) return
      const before = lastSeqOf(existing?.events ?? [])
      patch(taskId, (view) => ({ ...view, loading: true, error: null }))
      try {
        const [detail, events] = await Promise.all([
          window.api.agentTask.get({ taskId }),
          readPages(taskId,before)
        ])
        const changedDuringLoad=lastSeqOf(get().views[taskId]?.events ?? [])>before
        patch(taskId, (view) => ({
          ...view,
          detail,
          events: mergeEvents(view.events, events),
          loading: false,
          error: null,
          collapsed: view.detail ? view.collapsed : detail.task.status === 'succeeded' && detail.task.backgroundAt===undefined,
          expandedStepId: keepExpanded(detail, view.expandedStepId)
        }))
        if (changedDuringLoad) await get().refresh(taskId)
      } catch (error) {
        patch(taskId, (view) => ({ ...view, loading: false, error: toMessage(error) }))
      }
    },

    refresh: async (taskId) => {
      try {
        const detail = await window.api.agentTask.get({ taskId })
        applyDetail(taskId, detail)
      } catch (error) {
        patch(taskId, (view) => ({ ...view, error: toMessage(error) }))
      }
    },

    handleEvent: (push) => {
      const view = get().views[push.taskId]
      // 进度块未挂载时忽略实时事件：组件首次 ensure 会拉取全量详情与事件
      if (!view) return
      const lastSeq = lastSeqOf(view.events)
      if (push.event.seq <= lastSeq) return
      const hasGap = push.event.seq > lastSeq + 1
      patch(push.taskId, (current) => ({
        ...current,
        events: mergeEvents(current.events, [push.event])
      }))
      if (hasGap) {
        void (async () => {
          try {
            const missed = await readPages(push.taskId,lastSeq)
            patch(push.taskId, (current) => ({
              ...current,
              events: mergeEvents(current.events, missed)
            }))
          } catch (error) {
            patch(push.taskId, (current) => ({ ...current, error: toMessage(error) }))
          }
        })()
      }
      // 事件携带的是增量摘要，任务/步骤/审批状态以主进程查询结果为准
      if (!view.detail && view.loading) return
      void get().refresh(push.taskId)
    },

    cancel: async (taskId) => {
      try {
        applyDetail(taskId, await window.api.agentTask.cancel({ taskId }), true)
      } catch (error) {
        patch(taskId, (view) => ({ ...view, error: toMessage(error) }))
      }
    },

    approve: async (taskId, { approvalId, optionId, confirmedProd }) => {
      try {
        const detail = await window.api.agentTask.approve({
          taskId,
          approvalId,
          optionId,
          ...(confirmedProd ? { confirmedProd: true } : {})
        })
        applyDetail(taskId, detail, true)
      } catch (error) {
        patch(taskId, (view) => ({ ...view, error: toMessage(error) }))
        void get().refresh(taskId)
      }
    },

    retryStep: async (taskId, stepId) => {
      try {
        applyDetail(taskId, await window.api.agentTask.retryStep({ taskId, stepId }), true)
      } catch (error) {
        patch(taskId, (view) => ({ ...view, error: toMessage(error) }))
      }
    },

    takeover: async (taskId) => {
      try {
        applyDetail(taskId, await window.api.agentTask.takeover({ taskId }), true)
      } catch (error) {
        patch(taskId, (view) => ({ ...view, error: toMessage(error) }))
      }
    },

    setCollapsed: (taskId, collapsed) => patch(taskId, (view) => ({ ...view, collapsed })),

    toggleStep: (taskId, stepId) =>
      patch(taskId, (view) => ({
        ...view,
        expandedStepId: view.expandedStepId === stepId ? null : stepId
      })),

    clearError: (taskId) => patch(taskId, (view) => ({ ...view, error: null }))
  }
})
