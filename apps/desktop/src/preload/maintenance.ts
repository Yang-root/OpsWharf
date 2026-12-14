import type { MaintenanceApi } from '../shared/maintenance'

export function createMaintenanceApi(
  invoke: <T>(channel: string, ...payload: unknown[]) => Promise<T>
): MaintenanceApi {
  return {
    state: () => invoke('maintenance:state'),
    run: (request) => invoke('maintenance:run', request),
    lease: (request) => invoke('maintenance:lease', request),
    export: (id) => invoke('maintenance:export', id)
  }
}
