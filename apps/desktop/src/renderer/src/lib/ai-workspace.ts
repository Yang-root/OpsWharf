import type { AiWorkspaceAction } from '@shared/api'
import { useConnectionStore } from '../stores/connection.store'
import { useDiagnosisStore } from '../stores/diagnosis.store'
import { useLayoutStore } from '../stores/layout.store'
import { useUiStore } from '../stores/ui.store'
import { useWorkspaceStore } from '../stores/workspace.store'

/** AI 工具结果在聊天中展示的工作区引用。 */
export interface AiWorkspaceRef {
  kind: 'module' | 'sql' | 'chart' | 'redis' | 'ssh' | 'diagnosis' | 'mongo'
  label: string
  detail?: string
  error?: string
}

const CHART_TYPE_LABEL = {
  bar: '柱状图',
  line: '折线图',
  area: '面积图',
  scatter: '散点图',
  pie: '饼图'
} as const

/**
 * 把主进程推送的工作区动作落到界面：
 * 打开/复用对应 Tab、切到工作台视图，SQL 结果直接注入结果表。
 */
export async function applyAiWorkspaceAction(
  action: AiWorkspaceAction
): Promise<AiWorkspaceRef | null> {
  if (action.kind === 'module') {
    const { page, id, policy } = action
    const ui = useUiStore.getState()
    if (page === 'connections') {
      await useConnectionStore.getState().load()
      useLayoutStore.getState().setExplorerHidden(false)
      ui.navigate({ view: 'workbench', section: 'connections', editId: id })
    } else if (page === 'dependencies') ui.navigate({ view: 'insights', section: 'links' })
    else if (page === 'topology') ui.navigate({ view: 'alerts', section: 'topology' })
    else if (page === 'workflow' || page === 'runbooks')
      ui.navigate({ view: 'runbooks', section: page === 'workflow' ? 'workflow' : 'manual', id })
    else if (page === 'storage' && policy) ui.navigate({ view: 'storage', section: 'policy', policy })
    else if (page === 'dashboard' && id) ui.navigate({view:'dashboard',section:'sshCluster',connectionId:id})
    else if (page === 'trends' && action.trend) ui.navigate({view:'trends',section:'scope',...action.trend})
    else if (page === 'alerts' && id) {
      useUiStore.setState({alertPosition:{filter:'all',page:1,trace:{notificationId:id,section:'trace'}}})
      ui.navigate({view:'alerts',section:'module',id,key:crypto.randomUUID()})
    } else if (page === 'knowledge' || page === 'handover' || page === 'fault' || page === 'alerts' || page === 'settings')
      ui.navigate({view:page,section:'module',id,key:crypto.randomUUID()})
    else ui.setView(page)
    const labels = { connections:'连接管理', dependencies:'资源依赖', topology:'服务拓扑', storage:'存储治理',
      workflow:'任务编排', runbooks:'处理手册', scheduled:'定时任务', inspection:'巡检中心', releases:'发布中心',
      maintenance:'专项运维', infra:'基础设施', dashboard:'资源图谱',trends:'趋势',insights:'运维分析',
      alerts:'告警与通知',diagnosis:'诊断剧本',fault:'故障处理',handover:'交接班',knowledge:'知识库',settings:'设置' }
    return { kind:'module', label: labels[page], detail: policy ? '已预填扫描策略，尚未清理' : id }
  }
  if (action.kind === 'diagnosis') {
    useUiStore.getState().setView('diagnosis')
    useDiagnosisStore.getState().applyReport(action.report)
    const severe = action.report.findings.filter((item) => item.severity !== 'info').length
    return {
      kind: 'diagnosis',
      label: `诊断「${action.report.playbookName}」`,
      detail: `${action.report.steps.length} 步 · ${severe} 条异常发现`
    }
  }

  const connections = useConnectionStore.getState()
  if (!connections.loaded) await connections.load()
  const connection = useConnectionStore
    .getState()
    .items.find((item) => item.id === action.connectionId)
  if (!connection) return null

  useUiStore.getState().setView('workbench')
  const workspace = useWorkspaceStore.getState()

  if (action.kind === 'mongo_result') {
    if (connection.type !== 'mongodb') return null
    workspace.openMongoTab(connection, {
      database: action.database,
      collection: action.collection,
      operation: action.operation,
      input: action.input,
      field: action.field ?? '',
      skip: 0,
      limit: action.limit ?? 200
    })
    const tab = useWorkspaceStore
      .getState()
      .tabs.find((item) => item.kind === 'mongo' && item.connectionId === connection.id)
    if (!tab || tab.kind !== 'mongo') return null
    workspace.applyMongoResult(tab.id, {
      database: action.database,
      collection: action.collection,
      operation: action.operation,
      input: action.input,
      field: action.field ?? '',
      skip: 0,
      limit: action.limit ?? 200,
      result: action.result
    })
    return {
      kind: 'mongo',
      label: `MongoDB「${tab.title}」`,
      detail: `${action.database}.${action.collection} · ${action.result.rowCount} 条 · ${action.result.durationMs}ms`
    }
  }

  if (action.kind === 'open') {
    if (action.workspace === 'redis') {
      if (connection.type !== 'redis') return null
      workspace.openRedisTab(connection, { db: action.db, pattern: action.pattern })
      const tab = useWorkspaceStore
        .getState()
        .tabs.find((item) => item.kind === 'redis' && item.connectionId === connection.id)
      if (!tab || tab.kind !== 'redis') return null
      const detail = [
        `db${action.db ?? tab.db}`,
        action.pattern ? `pattern ${action.pattern}` : null
      ]
        .filter(Boolean)
        .join(' · ')
      return { kind: 'redis', label: `Redis「${tab.title}」`, detail }
    }

    if (connection.type !== 'ssh') return null
    workspace.openSshTab(connection)
    const tab = useWorkspaceStore
      .getState()
      .tabs.find((item) => item.kind === 'ssh' && item.connectionId === connection.id)
    return tab ? { kind: 'ssh', label: `SSH「${tab.title}」` } : null
  }

  if (connection.type !== 'mysql' && connection.type !== 'postgres') return null
  workspace.openSqlTab(connection)
  const tab = useWorkspaceStore
    .getState()
    .tabs.find((item) => item.kind === 'sql' && item.connectionId === connection.id)
  if (!tab) return null

  if (action.kind === 'sql_optimization') {
    workspace.applySqlOptimization(tab.id, {
      report: action.report,
      ...(action.compare ? { compare: action.compare } : {})
    })
    return {
      kind: 'sql',
      label: `SQL 优化「${tab.title}」`,
      detail:
        action.compare?.summary ??
        `${action.report.nodes.length} 个节点 · ${action.report.suggestions.length} 条建议`
    }
  }

  if (action.kind === 'sql_error') {
    workspace.applySqlResult(tab.id, { sql: action.sql, error: action.error })
    return {
      kind: 'sql',
      label: `SQL「${tab.title}」`,
      error: action.error
    }
  }

  if (action.kind === 'chart') {
    workspace.applyChartResult(tab.id, {
      sql: action.sql,
      result: action.result,
      chart: action.chart
    })
    return {
      kind: 'chart',
      label: `图表「${tab.title}」`,
      detail: `${CHART_TYPE_LABEL[action.chart.type]} · ${action.result.rows.length} 行`
    }
  }

  workspace.applySqlResult(tab.id, { sql: action.sql, result: action.result })
  return {
    kind: 'sql',
    label: `SQL「${tab.title}」`,
    detail: `${action.result.rows.length} 行 · ${action.result.durationMs}ms`
  }
}
