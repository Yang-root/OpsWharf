import { Activity, Bell, BookOpen, CalendarClock, ClipboardCheck, ClipboardList, Cloud, HardDrive, LayoutDashboard, LayoutGrid, Library, Rocket, ShieldAlert, Stethoscope, TrendingUp, Wrench, type LucideIcon } from 'lucide-react'
import type { AppView } from '../../stores/ui.store'

export const navigation = [
  ['workbench', '工作台', LayoutDashboard],
  ['dashboard', '仪表盘', LayoutGrid],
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
