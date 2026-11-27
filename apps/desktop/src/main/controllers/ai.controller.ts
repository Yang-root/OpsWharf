import type { IpcMain } from 'electron'
import type {
  AiApprovalInput,
  AiCopilotInput,
  AiPromptInput,
  AiSessionInput,
  AiSetApiKeyInput
} from '../../shared/api'
import { aiEngine } from '../ai/engine'
import { exportAiAudit } from '../ai/audit-export'

export function registerAiController(ipc: IpcMain): void {
  ipc.handle('ai:status', () => aiEngine.getStatus())
  ipc.handle('ai:setApiKey', (_event, input: AiSetApiKeyInput) => aiEngine.setApiKey(input.apiKey))
  ipc.handle('ai:start', (event) => aiEngine.start(event.sender))
  ipc.handle('ai:copilot', (_event, input: AiCopilotInput) => aiEngine.copilot(input))
  ipc.handle('ai:prompt', (_event, input: AiPromptInput) => aiEngine.prompt(input))
  ipc.handle('ai:approval', (_event, input: AiApprovalInput) => aiEngine.respondApproval(input))
  ipc.handle('ai:cancel', (_event, input: AiSessionInput) => aiEngine.cancel(input))
  ipc.handle('ai:exportAudit', () => exportAiAudit())
}
