import { randomUUID } from 'node:crypto'
import type {
  ServerHealthHistoryResult,
  ServerHealthSnapshot,
  ServerHealthTrendPoint
} from '../../shared/api'
import { readConnections } from '../models/connection.repository'
import { deployTargetRevision } from './deploy.service'
import { resolveSshTarget } from './ssh.service'
import {
  isAbortLikeError,
  probeServerHealthHost,
  SERVER_HEALTH_TIMEOUT_MS,
  type ServerHealthProbeRequest,
  type ServerHealthRawProbe
} from '../connectors/server-health.connector'
import {
  buildServerHealthSnapshot,
  computeTrendStats,
  extractTrendPoint,
  summarizeTrend,
  validateCancelInput,
  validateHistoryInput,
  validateSnapshotInput
} from './server-health.model'

export const TREND_RETENTION_MS = 30 * 60 * 1000
export const MAX_TREND_POINTS = 360
export const MAX_TREND_HOSTS = 20
export const MAX_CONCURRENT_HEALTH_PROBES = 4

interface HostTrendRing {
  targetRevision: string
  /** 完整连接指纹（deployTargetRevision），仅内部用于缓存失效判定。 */
  targetFingerprint: string
  lastAccess: number
  points: ServerHealthTrendPoint[]
}

interface FlightSubscriber {
  id: string
  ownerId: string
  cleanup: () => void
  resolve: (snapshot: ServerHealthSnapshot) => void
  reject: (error: Error) => void
}

interface InFlightProbe {
  key: string
  connectionId: string
  upstream: AbortController
  subscribers: Map<string, FlightSubscriber>
}

export interface CollectServerHealthContext {
  ownerId: string
  signal?: AbortSignal
  /** 仅用于测试注入自定义探针 */
  probe?: (
    target: import('../connectors/ssh.connector').SshTarget,
    request: ServerHealthProbeRequest,
    signal: AbortSignal,
    timeoutMs: number
  ) => Promise<ServerHealthRawProbe>
  now?: () => number
}

export interface HistoryQueryContext {
  expectedRevision?: string
  now?: () => number
}

const trendStore = new Map<string, HostTrendRing>()
const inFlight = new Map<string, InFlightProbe>()

function makeAbortError(): Error {
  const err = new Error('服务器状态采集已取消')
  err.name = 'AbortError'
  return err
}

function pruneTrendRing(ring: HostTrendRing, nowMs: number): void {
  const cutoff = nowMs - TREND_RETENTION_MS
  let drop = 0
  while (drop < ring.points.length && ring.points[drop].at < cutoff) {
    drop += 1
  }
  if (drop > 0) ring.points.splice(0, drop)
  if (ring.points.length > MAX_TREND_POINTS) {
    ring.points.splice(0, ring.points.length - MAX_TREND_POINTS)
  }
}

function recordTrendPoint(
  connectionId: string,
  targetRevision: string,
  targetFingerprint: string,
  point: ServerHealthTrendPoint,
  nowMs: number
): void {
  let ring = trendStore.get(connectionId)
  if (!ring || ring.targetFingerprint !== targetFingerprint) {
    ring = {
      targetRevision,
      targetFingerprint,
      lastAccess: nowMs,
      points: []
    }
    trendStore.set(connectionId, ring)
  } else {
    ring.targetRevision = targetRevision
    ring.lastAccess = nowMs
  }
  ring.points.push(point)
  pruneTrendRing(ring, nowMs)

  // LRU 淘汰超出上限的主机缓冲
  if (trendStore.size > MAX_TREND_HOSTS) {
    let oldestKey: string | null = null
    let oldestTime = Infinity
    for (const [key, value] of trendStore.entries()) {
      if (value.lastAccess < oldestTime) {
        oldestTime = value.lastAccess
        oldestKey = key
      }
    }
    if (oldestKey) trendStore.delete(oldestKey)
  }
}

function detachSubscriber(flight: InFlightProbe, subId: string, reason?: Error): void {
  const sub = flight.subscribers.get(subId)
  if (!sub) return
  flight.subscribers.delete(subId)
  sub.cleanup()
  if (reason) sub.reject(reason)
  // 引用计数归零才中止底层 SSH 采集，避免误杀同一主机上的 Agent 或其他窗口订阅
  if (flight.subscribers.size === 0) {
    inFlight.delete(flight.key)
    flight.upstream.abort()
  }
}

/**
 * 双入口同源核心（供 IPC 面板与 Agent MCP 工具共用）：
 * 1. 先执行 resolveSshTarget(connectionId, expectedRevision) 校验连接存在、类型与修订；
 * 2. 再按 targetFingerprint = deployTargetRevision(connection) 构造单飞键入引用计数订阅池；
 * 3. 各订阅者持独立 AbortSignal，全员取消或 15s 超时才中止底层 SSH 连接。
 */
export async function collectServerHealth(
  rawInput: unknown,
  ctx: CollectServerHealthContext
): Promise<ServerHealthSnapshot> {
  const input = validateSnapshotInput(rawInput)
  if (ctx.signal?.aborted) throw makeAbortError()

  // 必先完成连接解析与修订校验，再进入单飞池
  const { connection, target } = await resolveSshTarget(input.connectionId, input.expectedRevision)
  if (ctx.signal?.aborted) throw makeAbortError()

  const targetRevision = connection.updatedAt
  const targetFingerprint = deployTargetRevision(connection)
  const sortedSections = [...input.sections].sort()
  const key = `${input.connectionId}|${targetFingerprint}|${sortedSections.join(',')}|${input.topN}`
  const nowFn = ctx.now ?? Date.now

  let flight = inFlight.get(key)
  if (!flight) {
    if (inFlight.size >= MAX_CONCURRENT_HEALTH_PROBES) {
      throw new Error(`同时采集的主机数量已达上限（${MAX_CONCURRENT_HEALTH_PROBES}），请稍后重试`)
    }
    const upstream = new AbortController()
    const created: InFlightProbe = {
      key,
      connectionId: input.connectionId,
      upstream,
      subscribers: new Map()
    }
    inFlight.set(key, created)
    flight = created

    const startedAt = nowFn()
    const probeFn = ctx.probe ?? probeServerHealthHost
    void Promise.resolve()
      .then(() =>
        probeFn(
          target,
          { sections: input.sections, topN: input.topN },
          upstream.signal,
          SERVER_HEALTH_TIMEOUT_MS
        )
      )
      .then((raw) => {
        const finishedAt = nowFn()
        const snapshot = buildServerHealthSnapshot({
          connectionId: connection.id,
          connectionName: connection.name,
          env: connection.env,
          targetRevision,
          requestedSections: input.sections,
          topN: input.topN,
          collectedAt: finishedAt,
          durationMs: finishedAt - startedAt,
          raw
        })
        if (snapshot.ok && !upstream.signal.aborted) {
          recordTrendPoint(
            connection.id,
            targetRevision,
            targetFingerprint,
            extractTrendPoint(snapshot),
            finishedAt
          )
        }
        if (inFlight.get(key) === created) inFlight.delete(key)
        for (const sub of [...created.subscribers.values()]) {
          created.subscribers.delete(sub.id)
          sub.cleanup()
          sub.resolve(snapshot)
        }
      })
      .catch((cause) => {
        if (inFlight.get(key) === created) inFlight.delete(key)
        const error = cause instanceof Error ? cause : new Error(String(cause))
        for (const sub of [...created.subscribers.values()]) {
          created.subscribers.delete(sub.id)
          sub.cleanup()
          sub.reject(error)
        }
      })
  }

  const activeFlight = flight
  return new Promise<ServerHealthSnapshot>((resolve, reject) => {
    const subId = randomUUID()
    const onAbort = (): void => detachSubscriber(activeFlight, subId, makeAbortError())
    ctx.signal?.addEventListener('abort', onAbort, { once: true })
    activeFlight.subscribers.set(subId, {
      id: subId,
      ownerId: ctx.ownerId,
      cleanup: () => ctx.signal?.removeEventListener('abort', onAbort),
      resolve,
      reject
    })
  })
}

/**
 * 仅取消指定 ownerId（如窗口 webContents.id 或独立调用方）的订阅；
 * 若同一主机仍有 Agent 或其他窗口订阅，则底层 SSH 采集不受影响。
 */
export function cancelServerHealthByOwner(ownerId: string, rawInput?: unknown): void {
  const connectionId = rawInput !== undefined ? validateCancelInput(rawInput).connectionId : undefined
  for (const flight of [...inFlight.values()]) {
    if (connectionId && flight.connectionId !== connectionId) continue
    for (const sub of [...flight.subscribers.values()]) {
      if (sub.ownerId === ownerId) {
        detachSubscriber(flight, sub.id, makeAbortError())
      }
    }
  }
}

/** 应用退出时回收全部在途只读采集与 SSH 连接。 */
export function cancelAllServerHealth(): void {
  for (const flight of [...inFlight.values()]) {
    inFlight.delete(flight.key)
    for (const sub of [...flight.subscribers.values()]) {
      flight.subscribers.delete(sub.id)
      sub.cleanup()
      sub.reject(makeAbortError())
    }
    flight.upstream.abort()
  }
}

/**
 * 只读读取本地内存近 30 分钟短期趋势（零 SSH 连接）：
 * 读取前先查 readConnections() 校验连接存在性、SSH 类型、expectedRevision 与内部 targetFingerprint，
 * 连接删除或指纹变化时立即清除旧缓冲。
 */
export async function getServerHealthHistory(
  rawInput: unknown,
  ctx: HistoryQueryContext = {}
): Promise<ServerHealthHistoryResult> {
  const input = validateHistoryInput(rawInput)
  const connections = await readConnections()
  const connection = connections.find((item) => item.id === input.connectionId)
  if (!connection) {
    trendStore.delete(input.connectionId)
    throw new Error('连接不存在')
  }
  if (connection.type !== 'ssh') {
    trendStore.delete(input.connectionId)
    throw new Error('该连接不是 SSH 类型')
  }
  if (ctx.expectedRevision !== undefined && connection.updatedAt !== ctx.expectedRevision) {
    throw new Error('连接已更新，请重新核对采集目标')
  }

  const nowMs = (ctx.now ?? Date.now)()
  const targetRevision = connection.updatedAt
  const targetFingerprint = deployTargetRevision(connection)
  const ring = trendStore.get(connection.id)

  let points: ServerHealthTrendPoint[] = []
  let updatedAt: number | null = null
  if (ring) {
    if (ring.targetFingerprint !== targetFingerprint) {
      trendStore.delete(connection.id)
    } else {
      ring.lastAccess = nowMs
      pruneTrendRing(ring, nowMs)
      const windowCutoff = nowMs - input.minutes * 60 * 1000
      points = ring.points.filter((p) => p.at >= windowCutoff)
      updatedAt = ring.points.length > 0 ? ring.points[ring.points.length - 1].at : null
    }
  }

  const stats = computeTrendStats(points)
  const summary = summarizeTrend(input.minutes, points.length, stats)
  const stale = updatedAt === null || nowMs - updatedAt > 2 * 60 * 1000

  return {
    connectionId: connection.id,
    connectionName: connection.name,
    targetRevision,
    windowMinutes: input.minutes,
    sampleCount: points.length,
    updatedAt,
    stale,
    stats,
    points,
    summary,
    ...(points.length === 0
      ? { note: '当前会话内存中尚无该主机的短期趋势采样，请先刷新或调用 ops_server_health 采集实时状态。' }
      : {})
  }
}

export function getInFlightCountForTest(): number {
  return inFlight.size
}

export function resetServerHealthStateForTest(): void {
  cancelAllServerHealth()
  trendStore.clear()
}

export { isAbortLikeError }
