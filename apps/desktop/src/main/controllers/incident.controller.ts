import { traceAlert } from '../services/alert-trace.service'
import type { TraceRequest } from '../../shared/alert-trace'
import { incidentCase } from '../services/incident-case.service'
import type { IncidentCaseInput } from '../../shared/incidents'
import { analyzeIncident } from '../services/incident-analysis.service'
import { diagnoseIncident } from '../services/incident-check.service'
import { investigateIncident } from '../services/incident-investigation.service'
import { saveTopology, topologyState } from '../services/incident-topology.service'
import { incidentImpact, checkServiceHealth } from '../services/service-impact.service'
import type { InvestigationInput } from '../../shared/incidents'
import { listPolicies, savePolicy } from '../services/auto-diagnosis.service'
import type { CheckInput, PolicyInput } from '../../shared/incidents'
import type { IpcMain } from 'electron'
import type { IncidentResult, IncidentQuery, IncidentUpdate, MonitorConfig } from '../../shared/incidents'
import { IncidentError } from '../models/incident.repository'
import { setAlertIndexer } from '../services/alert.service'
import { configure, detail, incidentState, indexNotifications, list, startIncidents, sync } from '../services/incident.service'

async function result<T>(operation: () => T | Promise<T>): IncidentResult<T> {
  try { return { ok: true, data: await operation() } }
  catch (error) { return { ok: false, error: error instanceof IncidentError ? error.message : '事件中心暂不可用，请检查本机存储' } }
}
export function registerIncidentController(ipc: IpcMain) {
  ipc.handle('incidents:trace', (_, input: TraceRequest) => result(() => traceAlert(input)))
  ipc.handle('incidents:impact', (_, input: unknown) => result(() => incidentImpact(input,() => null,false)))
  ipc.handle('incidents:health', (_, input: unknown) => result(() => checkServiceHealth(input)))
  ipc.handle('incidents:topology', () => result(topologyState))
  ipc.handle('incidents:saveTopology', (_, input: unknown) => result(() => saveTopology(input)))
  ipc.handle('incidents:investigate', (_, input: InvestigationInput) => result(() => investigateIncident(input, () => null, false)))
  ipc.handle('incidents:policies', () => result(listPolicies))
  ipc.handle('incidents:policy', (_, input: PolicyInput) => result(() => savePolicy(input)))
  ipc.handle('incidents:case', (_, input: IncidentCaseInput) => result(() => incidentCase(input)))
  ipc.handle('incidents:analyze', (_, input: CheckInput) => result(() => analyzeIncident(input, () => null)))
  ipc.handle('incidents:diagnose', (_, input: CheckInput) => result(() => diagnoseIncident(input, () => null)))
  ipc.handle('incidents:state', () => result(incidentState))
  ipc.handle('incidents:configure', (_, input: MonitorConfig) => result(() => configure(input)))
  ipc.handle('incidents:sync', (_, version: number) => result(() => sync(version)))
  ipc.handle('incidents:list', (_, query: IncidentQuery) => result(() => list(query)))
  ipc.handle('incidents:detail', (_, id: string) => result(() => detail(id)))
  ipc.handle('incidents:update', (_, input: IncidentUpdate) => result(() => detail(input?.id, input)))
  setAlertIndexer(indexNotifications)
  startIncidents()
}
