import { workbenchLayout } from '../../lib/workbench-layout'
import { useLayoutStore } from '../../stores/layout.store'
import { type AppView, useUiStore } from '../../stores/ui.store'
import {
  Activity, Bell, BookOpen, Cable, CalendarClock, ClipboardCheck, ClipboardList, Cloud,
  GitFork, HardDrive, LayoutDashboard, Library, Network, Rocket, Server,
  ShieldAlert, Sparkles, Stethoscope, TrendingUp, Workflow, Wrench, Zap, type LucideIcon
} from 'lucide-react'

export const navigation = [
  ['workbench', '工作台', LayoutDashboard],
  ['server-health', '服务器监测', Server, 'CPU / GPU / 内存 / 磁盘 / 网络 / 进程'],
  ['dashboard', '资源图谱', Network],
  ['trends', '趋势', TrendingUp],
  ['inspection', '巡检中心', ClipboardCheck],
  ['handover', '交接班', ClipboardList],
  ['storage', '存储治理', HardDrive],
  ['infra', '基础设施', Cloud, 'Kubernetes / MinIO / GPU'],
  ['maintenance', '专项运维', Wrench, '备份 / 配置 / 容量 / 数据库维护'],
  ['insights', '运维分析', Activity, '日志 / 拓扑 / 根因分析 / 巡检清单'],
  ['diagnosis', '诊断剧本', Stethoscope],
  ['fault', '故障处理', ShieldAlert],
  ['runbooks', '处理手册', BookOpen],
  ['releases', '发布中心', Rocket],
  ['knowledge', '知识库', Library],
  ['scheduled', '定时任务', CalendarClock],
  ['alerts', '告警与通知', Bell]
] as const satisfies readonly [AppView, string, LucideIcon, string?][]

export type NavItem = { id: AppView | 'assistant' | 'connections' | 'links' | 'topology' | 'workflow'; label: string; icon: LucideIcon }
function page(id: typeof navigation[number][0]): NavItem {
  const [,label,icon] = navigation.find(row => row[0] === id)!
  return { id, label, icon }
}

export const groups: { label: string; icon: LucideIcon; items: NavItem[] }[] = [
  { label:'AI 工作台', icon:Sparkles, items:[
    page('workbench'), { id:'assistant', label:'打开 AI 助手', icon:Sparkles }
  ] },
  { label:'资源中心', icon:Cloud, items:[
    { id:'connections', label:'连接管理', icon:Cable }, page('infra'), page('storage'),
    { id:'links', label:'资源依赖', icon:GitFork }, { id:'topology', label:'服务拓扑', icon:Network }
  ] },
  { label:'应用管理', icon:Rocket, items:[page('releases')] },
  { label:'自动化', icon:Zap, items:[
    page('inspection'), page('scheduled'), page('runbooks'),
    { id:'workflow', label:'任务编排', icon:Workflow }, page('maintenance')
  ] },
  { label:'监控与事件', icon:Activity, items:[
    page('server-health'), page('dashboard'), page('trends'), page('alerts'), page('insights'),
    page('diagnosis'), page('fault'), page('handover')
  ] },
  { label:'知识库', icon:Library, items:[page('knowledge')] }
]

export function toggleWorkbenchExplorer(): void {
  const layout = useLayoutStore.getState()
  const { classicNav, sidebarWidth, aiWidth, aiCollapsed, explorerHidden } = layout
  const fits = workbenchLayout(window.innerWidth, { classicNav, sidebarWidth, aiWidth, aiCollapsed }).explorer
  if (fits && !explorerHidden) {
    layout.setExplorerHidden(true)
    return
  }
  layout.setExplorerHidden(false)
  if (!fits) layout.setAiCollapsed(true)
}

export function openNavItem(id: NavItem['id']) {
  const { view, destination, setView, navigate } = useUiStore.getState()
  const { setAiCollapsed, setExplorerHidden } = useLayoutStore.getState()
  switch (id) {
    case 'assistant': setView('workbench'); setAiCollapsed(false); break
    case 'workbench':
      if (view === 'workbench' && !destination) toggleWorkbenchExplorer()
      else { setExplorerHidden(false); setView('workbench') }
      break
    case 'connections':
      if (view === 'workbench' && destination?.section === 'connections') toggleWorkbenchExplorer()
      else {
        if (!workbenchLayout(window.innerWidth, useLayoutStore.getState()).explorer) setAiCollapsed(true)
        setExplorerHidden(false)
        navigate({ view: 'workbench', section: id })
      }
      break
    case 'links': navigate({view:'insights',section:id}); break
    case 'topology': navigate({view:'alerts',section:id}); break
    case 'workflow': navigate({view:'runbooks',section:id}); break
    default: setView(id)
  }
}
