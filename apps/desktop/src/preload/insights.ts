import type { InsightReply, InsightsApi } from '../shared/insights'

export function createInsightsApi(
  invoke: <T>(channel: string, ...payload: unknown[]) => Promise<T>
): InsightsApi {
  async function call<T>(action: keyof InsightsApi, ...args: unknown[]): Promise<T> {
    const reply = await invoke<InsightReply<T>>('insights:' + action, ...args)
    if (!reply.ok) throw new Error(reply.error)
    return reply.data
  }
  return {
    state: () => call('state'),
    relations: (id) => call('relations', id),
    draft: (input) => call('draft', input),
    review: (input) => call('review', input),
    run: (input) => call('run', input),
    logs: (input) => call('logs', input),
    link: (input) => call('link', input),
    unlink: (id) => call('unlink', id)
  }
}
