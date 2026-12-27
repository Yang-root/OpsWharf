import { governanceOverview } from '../ai/governance-overview'
import type { IpcMain } from 'electron'
import type {
  AiApprovalInput,
  AiAuditQueryInput,
  AiCopilotInput,
  AiModelActiveInput,
  AiModelKeyInput,
  AiPolicyInput,
  AiPromptInput,
  AiProviderSaveInput,
  AiSessionInput,
  AiSetApiKeyInput,
  RevokeApprovalGrantInput
} from '../../shared/api'
import { aiEngine } from '../ai/engine'
import { exportAiAudit, listAiAudit } from '../ai/audit-export'
import { aiModelSettingsService } from '../services/ai-model-settings.service'

export function registerAiController(ipc: IpcMain): void {
  ipc.handle('ai:status', () => aiEngine.getStatus())
  ipc.handle('ai:setApiKey', (_event, input: AiSetApiKeyInput) => aiEngine.setApiKey(input.apiKey))
  ipc.handle('ai:models', () => aiModelSettingsService.getView())
  ipc.handle('ai:models:saveProvider', (_event, input: AiProviderSaveInput) =>
    aiModelSettingsService.saveProvider(input)
  )
  ipc.handle('ai:models:removeProvider', (_event, input: { providerId: string }) =>
    aiModelSettingsService.removeProvider(input)
  )
  ipc.handle('ai:models:setKey', (_event, input: AiModelKeyInput) =>
    aiModelSettingsService.setKey(input)
  )
  ipc.handle('ai:models:setActive', (_event, input: AiModelActiveInput) =>
    aiModelSettingsService.setActive(input)
  )
  ipc.handle('ai:start', (event) => aiEngine.start(event.sender))
  ipc.handle('ai:copilot', (_event, input: AiCopilotInput) => aiEngine.copilot(input))
  ipc.handle('ai:prompt', (_event, input: AiPromptInput) => aiEngine.prompt(input))
  ipc.handle('ai:approval', (event, input: AiApprovalInput) => aiEngine.respondApproval(input,event.sender))
  ipc.handle('ai:listApprovalGrants', (event) => aiEngine.listApprovalGrants(event.sender))
  ipc.handle('ai:revokeApprovalGrant', (event, input: RevokeApprovalGrantInput) =>
    aiEngine.revokeApprovalGrant(input, event.sender)
  )
  ipc.handle('ai:cancel', (_event, input: AiSessionInput) => aiEngine.cancel(input))
  ipc.handle('ai:governanceOverview', () => governanceOverview())
  ipc.handle('ai:exportAudit', (_event,input?:AiAuditQueryInput) => exportAiAudit(input))
  ipc.handle('ai:audit', (_event, input?: AiAuditQueryInput) => listAiAudit(input))
  ipc.handle('ai:usage', () => aiEngine.getUsage())
  ipc.handle('ai:memory', () => aiEngine.getMemory())
  ipc.handle('ai:clearMemory', () => aiEngine.clearMemory())
  ipc.handle('ai:policy', () => aiEngine.getPolicy())
  ipc.handle('ai:setPolicy', (_event, input: AiPolicyInput) => aiEngine.setPolicy(input))
}
