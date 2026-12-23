import type { InfraApi } from '../shared/infra'

export function createInfraApi(invoke: <T>(channel: string, ...args: unknown[]) => Promise<T>): InfraApi {
  return {
    kube: (input) => invoke('infra:kube', input),
    profiles: () => invoke('infra:profiles'),
    read: (input) => invoke('infra:read', input),
    act: (input) => invoke('infra:act', input),
    jobs: () => invoke('infra:jobs')
  }
}
