import { writeFile } from 'node:fs/promises'
import { BrowserWindow, dialog } from 'electron'
import type {
  AlertNotification,
  FaultEventDetail,
  HandoverExportInput,
  HandoverExportResult,
  HandoverGenerateInput,
  HandoverReport,
  HandoverSourceId,
  ReleaseRecord,
  ScheduledRunRecord
} from '../../shared/api'
import { readNotifications } from '../models/alert.repository'
import { readConnections } from '../models/connection.repository'
import { listFaultEvents } from '../models/fault.repository'
import { readReleaseRecords } from '../models/release.repository'
import { readScheduledRuns } from '../models/scheduled-task.repository'
import {
  buildHandoverReport,
  handoverErrorMessage,
  handoverToMarkdown,
  normalizeHandoverPeriod
} from './handover.model'

export interface HandoverDeps {
  listRuns: () => Promise<ScheduledRunRecord[]>
  listEvents: () => Promise<FaultEventDetail[]>
  listNotifications: () => Promise<AlertNotification[]>
  listReleases: () => Promise<ReleaseRecord[]>
  listConnections: () => Promise<{ id: string; name: string; type: string }[]>
  now: () => number
}

const defaultDeps: HandoverDeps = {
  listRuns: readScheduledRuns,
  // 仓储层会按事件上限裁剪；这里取足够多，避免默认 100 条漏掉未结束事件
  listEvents: () => listFaultEvents({ limit: 500 }),
  listNotifications: readNotifications,
  listReleases: readReleaseRecords,
  listConnections: async () =>
    (await readConnections()).map((item) => ({
      id: item.id,
      name: item.name,
      type: item.type
    })),
  now: () => Date.now()
}

export interface HandoverOptions {
  deps?: Partial<HandoverDeps>
  /** Agent 作用域；null 表示不限制。在采集层裁剪，保证统计与明细一致。 */
  scope?: ReadonlySet<string> | null
}

/**
 * 只读聚合四类本地记录，生成交接班报告。
 * 单一来源失败只标记该来源，不阻断其他来源；整体结论会因此变为采集不完整。
 */
export async function generateHandoverReport(
  input: HandoverGenerateInput = {},
  options: HandoverOptions = {}
): Promise<HandoverReport> {
  const deps: HandoverDeps = { ...defaultDeps, ...options.deps }
  const periodHours = normalizeHandoverPeriod(input.periodHours)
  const scope = options.scope ?? null
  const sourceErrors: Partial<Record<HandoverSourceId, string>> = {}

  const collect = async <T>(id: HandoverSourceId, read: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await read()
    } catch (error) {
      sourceErrors[id] = handoverErrorMessage(error)
      return []
    }
  }

  const [runsRaw, eventsRaw, notificationsRaw, releasesRaw, connectionsRaw] = await Promise.all([
    collect('inspection', deps.listRuns),
    collect('fault', deps.listEvents),
    collect('alert', deps.listNotifications),
    collect('release', deps.listReleases),
    deps.listConnections()
  ])

  const inScope = (connectionId: string | undefined): boolean =>
    scope === null || (connectionId !== undefined && scope.has(connectionId))

  const runs = runsRaw
    .map((run) => {
      if (scope === null) return run
      const items = run.items.filter((item) => inScope(item.connectionId))
      const anomalies = (run.analysis?.anomalies ?? []).filter((item) => inScope(item.connectionId))
      return {
        ...run,
        items,
        ...(run.analysis ? { analysis: { ...run.analysis, anomalies } } : {})
      }
    })
    .filter(
      (run) =>
        scope === null ||
        run.items.length > 0 ||
        (run.analysis?.anomalies.length ?? 0) > 0
    )

  const events = eventsRaw.filter((event) => inScope(event.connectionId))
  const notifications = notificationsRaw.filter((item) =>
    item.connectionId ? inScope(item.connectionId) : scope === null
  )
  const releases = releasesRaw.filter((record) => inScope(record.connectionId))
  const connections = connectionsRaw.filter((item) => inScope(item.id))

  return buildHandoverReport({
    now: deps.now(),
    periodHours,
    runs,
    events,
    notifications,
    releases,
    connections,
    sourceErrors
  })
}

async function saveReport(
  defaultName: string,
  extension: 'json' | 'md',
  content: string
): Promise<HandoverExportResult> {
  const name = defaultName.toLowerCase().endsWith(`.${extension}`)
    ? defaultName
    : `${defaultName}.${extension}`
  const options = {
    defaultPath: name,
    filters: [{ name: extension === 'md' ? 'Markdown' : 'JSON', extensions: [extension] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const result = focused
    ? await dialog.showSaveDialog(focused, options)
    : await dialog.showSaveDialog(options)

  if (result.canceled || !result.filePath) return { saved: false }

  await writeFile(result.filePath, content, 'utf8')
  return { saved: true, path: result.filePath }
}

export async function exportHandoverReport(
  input: HandoverExportInput
): Promise<HandoverExportResult> {
  if (input.format === 'markdown') {
    return saveReport(input.defaultName, 'md', handoverToMarkdown(input.report))
  }

  const payload = {
    exportedAt: new Date().toISOString(),
    ...input.report
  }
  return saveReport(input.defaultName, 'json', JSON.stringify(payload, null, 2))
}
