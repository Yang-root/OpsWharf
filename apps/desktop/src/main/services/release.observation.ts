import type { Client } from 'ssh2'
import type {
  DockerContainerInfo,
  ReleaseApplication,
  ReleaseObservationConfig,
  ReleaseObservationResult,
  ReleaseObservationSample
} from '../../shared/api'
import {
  listDockerComposePsRecords,
  listDockerContainers,
  probeHttpHealthTimed,
  readDockerContainerLogs,
  type ComposePsRecord
} from '../connectors/docker.connector'
import { connectSshClient } from '../connectors/ssh.connector'
import { getReleaseRecord, readReleaseRecords, upsertReleaseRecord } from '../models/release.repository'
import { evaluateAgentServices, evaluateComposeHealth } from './deploy.model'
import { normalizeReleaseObservationConfig } from './release.model'
import { resolveSshTarget } from './ssh.service'

const MAX_SAMPLES = 60
const MAX_LOG_CONTAINERS = 5
const MAX_LOG_LINES = 200
const MAX_MATCHES = 20
const STOP_AFTER_FAILURES = 3

export interface ObservationLogResult {
  hits: number
  matches: ReleaseObservationResult['errorLogMatches']
  warnings: string[]
}

export interface ObservationDeps {
  project?: { revision:string; services:string[]; check:()=>void; localSocket:boolean }
  connect?: (connectionId: string) => Promise<Client>
  listComposePs?: (client: Client, project: string) => Promise<ComposePsRecord[]>
  listContainers?: (client: Client, project: string) => Promise<DockerContainerInfo[]>
  probeHttp?: (
    client: Client,
    url: string
  ) => Promise<{ status: number | null; latencyMs: number | null }>
  readLogs?: (client: Client, containerId: string) => Promise<string>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

const observationTasks = new Map<string, Promise<void>>()

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function probeUrlOf(application: ReleaseApplication): string {
  return (
    application.observation.httpUrl ||
    (application.health.type === 'http' ? (application.health.url ?? '') : '')
  )
}

export function isHttpSuccess(status: number | null): boolean {
  return status !== null && status >= 200 && status < 400
}

/** 单次采样失败：容器异常或 HTTP 未返回 2xx/3xx。 */
export function isObservationSampleFailure(sample: ReleaseObservationSample): boolean {
  return !sample.containersOk || (sample.httpAttempted && !isHttpSuccess(sample.httpStatus))
}

export function countKeywordMatches(
  text: string,
  keywords: string[]
): { hits: number; matches: { keyword: string; excerpt: string }[] } {
  if (keywords.length === 0) return { hits: 0, matches: [] }
  let hits = 0
  const matches: { keyword: string; excerpt: string }[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const lower = line.toLowerCase()
    const keyword = keywords.find((item) => lower.includes(item.toLowerCase()))
    if (!keyword) continue
    hits += 1
    if (matches.length < MAX_MATCHES) {
      matches.push({ keyword, excerpt: line.slice(0, 200) })
    }
    if (hits >= 1000) break
  }
  return { hits, matches }
}

export interface ObservationOutcome {
  status: ReleaseObservationResult['status']
  recommendation: ReleaseObservationResult['recommendation']
  message: string
  errorRatePercent: number | null
  latencyAvgMs: number | null
  latencyMaxMs: number | null
  errorLogHits: number
}

/** 汇总采样与日志：容器/错误率建议回滚，延迟/关键字/采集失败建议人工。 */
export function evaluateObservationOutcome(
  config: ReleaseObservationConfig,
  samples: ReleaseObservationSample[],
  logs: ObservationLogResult,
  collectionError: string | null
): ObservationOutcome {
  const attempts = samples.filter((sample) => sample.httpAttempted).length
  const successes = samples.filter(
    (sample) => sample.httpAttempted && isHttpSuccess(sample.httpStatus)
  ).length
  const errorRatePercent =
    attempts > 0 ? Math.round(((attempts - successes) / attempts) * 1000) / 10 : null
  const latencies = samples
    .filter((sample) => sample.httpAttempted && isHttpSuccess(sample.httpStatus))
    .map((sample) => sample.latencyMs)
    .filter((value): value is number => value !== null)
  const latencyAvgMs =
    latencies.length > 0
      ? Math.round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length)
      : null
  const latencyMaxMs = latencies.length > 0 ? Math.max(...latencies) : null
  const containerFailures = samples.filter((sample) => !sample.containersOk).length

  const base = {
    errorRatePercent,
    latencyAvgMs,
    latencyMaxMs,
    errorLogHits: logs.hits
  }

  if (collectionError || samples.length === 0) {
    return {
      ...base,
      status: 'failed',
      recommendation: 'manual',
      message: `观察未采集到有效数据：${collectionError ?? '样本为空'}，请人工确认`
    }
  }

  if (containerFailures > 0) {
    return {
      ...base,
      status: 'failed',
      recommendation: 'rollback',
      message: `观察失败：${containerFailures} 次采样容器异常，建议回滚`
    }
  }

  if (errorRatePercent !== null && errorRatePercent > config.maxErrorRatePercent) {
    return {
      ...base,
      status: 'failed',
      recommendation: 'rollback',
      message: `观察失败：HTTP 错误率 ${errorRatePercent}% 超过阈值 ${config.maxErrorRatePercent}%，建议回滚`
    }
  }

  if (latencyAvgMs !== null && latencyAvgMs > config.maxLatencyMs) {
    return {
      ...base,
      status: 'failed',
      recommendation: 'manual',
      message: `观察失败：平均延迟 ${latencyAvgMs}ms 超过阈值 ${config.maxLatencyMs}ms，请人工判断`
    }
  }

  if (logs.hits > 0) {
    return {
      ...base,
      status: 'failed',
      recommendation: 'manual',
      message: `观察失败：错误日志命中 ${logs.hits} 次，请人工判断`
    }
  }

  const httpText =
    attempts > 0
      ? `HTTP 成功率 ${Math.round((successes / attempts) * 1000) / 10}%，平均延迟 ${latencyAvgMs ?? '-'}ms`
      : '未配置 HTTP 探针'
  return {
    ...base,
    status: 'passed',
    recommendation: 'none',
    message: `观察通过：${samples.length} 次采样，${httpText}，无错误日志关键字`
  }
}

async function collectSample(
  client: Client,
  project: string,
  probeUrl: string,
  deps: ObservationDeps,
  now: () => number
): Promise<ReleaseObservationSample> {
  const listComposePs = deps.listComposePs ?? ((c:Client,p:string)=>listDockerComposePsRecords(c,p,deps.project?.localSocket))
  const probeHttp = deps.probeHttp ?? probeHttpHealthTimed
  let containersTotal = 0
  let containersRunning = 0
  let containersUnhealthy = 0
  let containersOk = false
  const details: string[] = []

  try {
    const records = await listComposePs(client, project)
    containersTotal = records.length
    containersRunning = records.filter((record) => record.state === 'running').length
    containersUnhealthy = records.filter((record) => record.health === 'unhealthy').length
    const health = deps.project ? evaluateAgentServices(records,deps.project.services) : evaluateComposeHealth(records)
    containersOk = health.ok
    details.push(health.detail)
  } catch (error) {
    if (deps.project) throw Error('无法采集容器状态')
    details.push(`容器状态读取失败：${message(error)}`)
  }

  let httpAttempted = false
  let httpStatus: number | null = null
  let latencyMs: number | null = null
  if (probeUrl) {
    httpAttempted = true
    try {
      const probe = await probeHttp(client, probeUrl)
      httpStatus = probe.status
      latencyMs = probe.latencyMs
      details.push(
        probe.status === null
          ? 'HTTP 探针无响应'
          : `HTTP ${probe.status}${probe.latencyMs === null ? '' : ` · ${probe.latencyMs}ms`}`
      )
    } catch (error) {
      if (deps.project) throw Error('HTTP 探针采集失败')
      details.push(`HTTP 探针失败：${message(error)}`)
    }
  }

  return {
    at: new Date(now()).toISOString(),
    containersTotal,
    containersRunning,
    containersUnhealthy,
    containersOk,
    httpAttempted,
    httpStatus,
    latencyMs,
    detail: details.join('；')
  }
}

async function collectErrorLogs(
  client: Client,
  project: string,
  keywords: string[],
  deps: ObservationDeps
): Promise<ObservationLogResult> {
  const result: ObservationLogResult = { hits: 0, matches: [], warnings: [] }
  if (keywords.length === 0) return result
  const listContainers = deps.listContainers ?? listDockerContainers
  const readLogs =
    deps.readLogs ??
    ((instance: Client, containerId: string) =>
      readDockerContainerLogs(instance, containerId, MAX_LOG_LINES).then((value) => value.text))

  let containers: DockerContainerInfo[]
  try {
    containers = (await listContainers(client, project)).filter(
      (container) => container.project === project
    )
  } catch (error) {
    result.warnings.push(`读取项目容器失败，错误日志未检查：${message(error)}`)
    return result
  }

  if (deps.project && (!containers.length || containers.length > MAX_LOG_CONTAINERS)) {
    result.warnings.push('未能完整覆盖项目容器日志')
  }
  for (const container of containers.slice(0, MAX_LOG_CONTAINERS)) {
    try {
      const text = await readLogs(client, container.id)
      const matched = countKeywordMatches(text, keywords)
      result.hits += matched.hits
      for (const match of matched.matches) {
        if (result.matches.length >= MAX_MATCHES) break
        result.matches.push({
          container: container.name || container.service || container.id.slice(0, 12),
          keyword: match.keyword,
          excerpt: match.excerpt
        })
      }
    } catch (error) {
      result.warnings.push(
        `读取容器 ${container.name || container.id.slice(0, 12)} 日志失败：${message(error)}`
      )
    }
  }
  return result
}

async function persist(
  releaseId: string,
  observation: ReleaseObservationResult
): Promise<void> {
  const record = await getReleaseRecord(releaseId).catch(() => null)
  if (!record) return
  record.observation = observation
  await upsertReleaseRecord(record)
}

async function runObservation(
  releaseId: string,
  application: ReleaseApplication,
  deps: ObservationDeps
): Promise<void> {
  const record = await getReleaseRecord(releaseId).catch(() => null)
  if (!record) return
  const config = normalizeReleaseObservationConfig(application.observation)
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? sleepDefault
  const probeUrl = probeUrlOf(application)
  const startedAt = new Date(now()).toISOString()
  const result: ReleaseObservationResult = {
    status: 'running',
    config,
    startedAt,
    finishedAt: null,
    samples: [],
    errorRatePercent: null,
    latencyAvgMs: null,
    latencyMaxMs: null,
    errorLogHits: 0,
    errorLogMatches: [],
    warnings: [],
    recommendation: 'none',
    message: '观察中'
  }
  record.observation = result
  await upsertReleaseRecord(record)

  let client: Client | null = null
  let collectionError: string | null = null
  let logs: ObservationLogResult = { hits: 0, matches: [], warnings: [] }
  try {
    if (deps.connect) {
      client = await deps.connect(application.connectionId)
    } else {
      const { target } = await resolveSshTarget(application.connectionId,deps.project?.revision)
      client = await connectSshClient(target)
    }
    const deadline = now() + config.windowSec * 1000
    const complete: ReleaseObservationSample[] = []
    let consecutiveFailures = 0
    for (;;) {
      deps.project?.check()
      const sample = await collectSample(client, application.project, probeUrl, deps, now)
      if (deps.project) complete.push(sample)
      result.samples.push(sample)
      if (result.samples.length > MAX_SAMPLES) result.samples.shift()
      consecutiveFailures = isObservationSampleFailure(sample) ? consecutiveFailures + 1 : 0
      result.message = `观察中：已采样 ${result.samples.length} 次`
      await persist(releaseId, result)
      if (consecutiveFailures >= STOP_AFTER_FAILURES) {
        result.warnings.push(`连续 ${STOP_AFTER_FAILURES} 次采样异常，已提前结束观察`)
        break
      }
      const remaining = deadline - now()
      if (remaining <= 0) break
      await sleep(Math.min(config.intervalSec * 1000, remaining))
    }
    logs = await collectErrorLogs(client, application.project, config.errorKeywords, deps)
    if (deps.project) {
      deps.project.check()
      if (logs.warnings.length || complete.length < 2 || complete.some(s => s.httpAttempted &&
        (s.httpStatus == null || (isHttpSuccess(s.httpStatus) && s.latencyMs == null)))) collectionError = '观察证据不完整'
      const outcome = evaluateObservationOutcome(config,complete,logs,collectionError)
      if (outcome.status === 'passed' && (now() < deadline || consecutiveFailures >= STOP_AFTER_FAILURES)) {
        collectionError = '未完成观察窗口'
      }
      // Evaluate the entire window before retaining only the most recent samples.
      result.samples = complete
    }
  } catch (error) {
    collectionError = deps.project ? '项目观察采集中断' : message(error)
  } finally {
    client?.end()
  }

  result.warnings.push(...logs.warnings)
  const outcome = evaluateObservationOutcome(config, result.samples, logs, collectionError)
  const final: ReleaseObservationResult = {
    ...result,
    ...outcome,
    status: outcome.status,
    finishedAt: new Date(now()).toISOString(),
    samples: result.samples.slice(-MAX_SAMPLES),
    errorLogMatches: deps.project ? [] : logs.matches
  }
  await persist(releaseId, final)
}

/** 发布成功后异步启动；不阻塞发布收尾与等待。 */
export function startReleaseObservation(
  releaseId: string,
  application: ReleaseApplication,
  deps: ObservationDeps = {}
): void {
  const config = normalizeReleaseObservationConfig(application.observation)
  if (!config.enabled) return
  if (observationTasks.has(releaseId)) return
  const task = runObservation(releaseId, application, deps).catch((error) => {
    console.error('发布后观察失败', message(error))
  })
  observationTasks.set(releaseId, task)
  void task.finally(() => observationTasks.delete(releaseId))
}

export async function waitForObservation(releaseId: string): Promise<void> {
  await observationTasks.get(releaseId)
}

/** 进程重启后 running 观察不会续跑，统一标记为中断，避免长期显示进行中。 */
export async function reconcileRunningObservations(): Promise<void> {
  const records = await readReleaseRecords()
  for (const record of records) {
    if (record.observation?.status !== 'running') continue
    record.observation = {
      ...record.observation,
      status: 'interrupted',
      finishedAt: new Date().toISOString(),
      recommendation: 'manual',
      message: '应用重启，观察中断，结果未知，请人工确认'
    }
    await upsertReleaseRecord(record)
  }
}

export function resetObservationStateForTest(): void {
  observationTasks.clear()
}
