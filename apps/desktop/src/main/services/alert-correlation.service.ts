import type {
  AlertCorrelationQueryInput,
  AlertCorrelationReport,
  AlertCorrelationSourceId,
  AlertNotification,
  FaultEventDetail,
  ReleaseRecord
} from '../../shared/api'
import { readNotifications } from '../models/alert.repository'
import { listFaultEvents } from '../models/fault.repository'
import { readReleaseRecords } from '../models/release.repository'
import {
  alertCorrelationErrorMessage,
  buildAlertCorrelationReport,
  normalizeAlertCorrelationQuery
} from './alert-correlation.model'

export interface AlertCorrelationDeps {
  listNotifications: () => Promise<AlertNotification[]>
  listFaultEvents: () => Promise<FaultEventDetail[]>
  listReleases: () => Promise<ReleaseRecord[]>
  now: () => number
}

const defaultDeps: AlertCorrelationDeps = {
  listNotifications: readNotifications,
  // 仓储层按事件上限裁剪；与交接班一致取足够多，避免漏掉未结束事件
  listFaultEvents: () => listFaultEvents({ limit: 500 }),
  listReleases: readReleaseRecords,
  now: () => Date.now()
}

export interface AlertCorrelationOptions {
  deps?: Partial<AlertCorrelationDeps>
  /** Agent 作用域；null 表示不限制。在采集层裁剪，保证统计与明细一致。 */
  scope?: ReadonlySet<string> | null
}

/**
 * 只读关联分析：读取通知、故障事件与发布记录，按「同规则同目标 + 时间窗」聚合，
 * 并关联同连接的故障与近期发布。单一来源失败只标记该来源，不阻断其他来源。
 */
export async function analyzeAlertCorrelations(
  input: AlertCorrelationQueryInput = {},
  options: AlertCorrelationOptions = {}
): Promise<AlertCorrelationReport> {
  const deps: AlertCorrelationDeps = { ...defaultDeps, ...options.deps }
  const scope = options.scope ?? null
  const { lookbackHours, windowMinutes } = normalizeAlertCorrelationQuery(input)
  const sourceErrors: Partial<Record<AlertCorrelationSourceId, string>> = {}

  const collect = async <T>(id: AlertCorrelationSourceId, read: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await read()
    } catch (error) {
      sourceErrors[id] = alertCorrelationErrorMessage(error)
      return []
    }
  }

  const [notificationsRaw, faultEventsRaw, releasesRaw] = await Promise.all([
    collect('notifications', deps.listNotifications),
    collect('fault', deps.listFaultEvents),
    collect('release', deps.listReleases)
  ])

  const inScope = (connectionId: string | undefined): boolean =>
    scope === null || (connectionId !== undefined && scope.has(connectionId))

  // 未绑定连接的通知在受限 scope 下不能确定归属，整体排除
  const notifications = notificationsRaw.filter((item) => inScope(item.connectionId))
  const faultEvents = faultEventsRaw.filter((event) => inScope(event.connectionId))
  const releases = releasesRaw.filter((record) => inScope(record.connectionId))

  return buildAlertCorrelationReport({
    now: deps.now(),
    lookbackHours,
    windowMinutes,
    notifications,
    faultEvents,
    releases,
    sourceErrors
  })
}
