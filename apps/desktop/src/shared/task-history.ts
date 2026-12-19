import type { Environment } from './api'

export const sources = {
  manual: '处理手册', workflow: '任务编排', scheduled: '定时运行', fault: '故障事件',
  deploy: 'Docker 部署', release: '应用发布', inspection: '手动巡检', diagnosis: '诊断报告'
} as const
export type TaskSource = keyof typeof sources
export type StoredSource = Exclude<TaskSource, 'inspection' | 'diagnosis'>
export const categories = {
  attention: '待我处理', active: '执行中', failed: '失败与中断', finished: '最近完成', stopped: '已停止'
}
export type Category = keyof typeof categories
export interface TaskRef { source: TaskSource; id: string }
export interface TaskRow extends TaskRef {
  title: string
  targets: string[]
  env?: Environment
  category: Category
  state: string
  at: string
  progress?: { processed: number; total: number | null }
  related?: TaskRef[]
}
export interface TaskPage {
  items: TaskRow[]
  unavailable: StoredSource[]
  limited: StoredSource[]
  at: string
}
export interface TaskDetail {
  row: TaskRow
  lines: string[]
}
export interface TaskHistoryApi {
  list: () => Promise<TaskPage>
  detail: (ref: TaskRef) => Promise<TaskDetail | null>
}
export const keyOf = (ref: TaskRef) => ref.source + ':' + ref.id
export const inWindow = (source: TaskSource) => source === 'inspection' || source === 'diagnosis'

export function compareTasks(a: TaskRow, b: TaskRow): number {
  const priority = (row: TaskRow) => row.source === 'manual' && row.category === 'attention' ? 0 :
    row.category === 'attention' ? 1 : 2
  return priority(a) - priority(b) || (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) ||
    keyOf(a).localeCompare(keyOf(b))
}
