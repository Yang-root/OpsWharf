export function attachmentKey(mode: 'agent' | 'copilot', epoch: number, connectionId?: string) {
  return mode + ':' + (mode === 'agent' ? epoch : connectionId ?? 'none')
}
