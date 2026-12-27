import type { IncidentQuery } from '@shared/incidents'
import { create } from 'zustand'
import { useLayoutStore } from './layout.store'

export interface Confirmation {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  resolve: (accepted: boolean) => void
}

export interface Toast {
  id: number
  message: string
  kind: 'success' | 'error' | 'info'
}

export type AppView =
  | 'workbench'
  | 'dashboard'
  | 'server-health'
  | 'trends'
  | 'settings'
  | 'inspection'
  | 'handover'
  | 'storage'
  | 'scheduled'
  | 'alerts'
  | 'diagnosis'
  | 'fault'
  | 'runbooks'
  | 'releases'
  | 'infra'
  | 'insights'
  | 'maintenance'
  | 'knowledge'

export type GraphView = 'dashboard' | 'infra' | 'alerts' | 'fault' | 'diagnosis' | 'knowledge' | 'handover' | 'trends'
export interface GraphEvidence {
  clusterId: string
  nodeId?: string
  connectionId?: string
  name: string
  pod?: string
  observedAt: number
  summary: string
}
export interface ScheduledPrefill {
  name: string
  templateId: string
  connectionIds: string[]
  cron?: string
}

export interface AlertRulePrefill {
  name: string
  templateId: string
  connectionIds: string[]
  metric: import('@shared/api').AlertMetric
  operator: import('@shared/api').AlertOperator
  threshold: number
  /** GPU / inode 等暂不支持告警阈值时的诚实说明 */
  unsupportedHint?: string
}

export type Destination =
  | { view: 'scheduled'; section: 'prefill'; prefill: ScheduledPrefill }
  | { view: 'alerts'; section: 'prefill'; prefill: AlertRulePrefill }
  | {view:'knowledge';section:'learning';taskId?:string}
  | {view:'trends';section:'scope';connectionIds:string[];days:7|14|30}
  | {view:'knowledge'|'handover'|'fault'|'alerts'|'settings';section:'module';id?:string;key:string}
  | { view: 'dashboard'; section: 'sshCluster'; connectionId: string }
  | { view: GraphView; section: 'k8s'; evidence: GraphEvidence }
  | { view: 'workbench'; section: 'connections'; editId?: string }
  | { view: 'storage'; section: 'policy'; policy: import('@shared/api').StorageScanInput }
  | { view: 'runbooks'; section: 'workflow' | 'manual'; id?: string }
  | { view: 'alerts'; section: 'topology' }
  | { view: 'insights'; section: 'links' }

export interface AlertPosition {
  filter: 'all' | 'unread'
  page: number
  trace?: {
    notificationId: string
    runId?: string
    section: 'trace' | 'incident' | 'fault'
    targetId?: string
  }
}

interface UiState {
  alertPosition: AlertPosition
  // 仅记当前窗口的位置，不缓存详情、授权或编辑内容。
  incidentPosition?: { query: IncidentQuery; id?: string }
  destination?: Destination
  navigate: (destination: Destination) => void
  confirmation: Confirmation | null
  toast: Toast | null
  view: AppView
  paletteOpen: boolean
  /** 待处理的“新建连接”请求，由连接浏览器打开对话框后消费 */
  pendingNewConnection: boolean
  setView: (view: AppView) => void
  openPalette: () => void
  closePalette: () => void
  togglePalette: () => void
  requestNewConnection: () => void
  consumeNewConnection: () => void
}

export const useUiStore = create<UiState>((set) => ({
  alertPosition: { filter: 'all', page: 1 },
  confirmation: null,
  toast: null,
  view: 'workbench',
  paletteOpen: false,
  pendingNewConnection: false,
  setView: (view) => set({ view, destination: undefined }),
  navigate: destination => set({ view: destination.view, destination }),
  openPalette: () => set({ paletteOpen: true }),
  closePalette: () => set({ paletteOpen: false }),
  togglePalette: () => set((state) => ({ paletteOpen: !state.paletteOpen })),
  requestNewConnection: () => {
    useLayoutStore.getState().setExplorerHidden(false)
    set({ pendingNewConnection: true, view: 'workbench', destination: undefined })
  },
  consumeNewConnection: () => set({ pendingNewConnection: false })
}))
