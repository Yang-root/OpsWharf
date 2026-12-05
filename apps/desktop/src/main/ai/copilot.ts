import type { AiCopilotInput } from '../../shared/api'
import { readConnections } from '../models/connection.repository'
import { composeCopilotPrompt, type CopilotConnectionInfo } from './copilot-prompt'

/** 读取连接元数据并组装 Prompt；不读取任何凭据。 */
export async function buildCopilotPrompt(
  input: AiCopilotInput,
  memoryBlock?: string
): Promise<string> {
  let connection: CopilotConnectionInfo | null = null
  const connectionId = input.context?.connectionId

  if (connectionId) {
    const items = await readConnections()
    const stored = items.find((item) => item.id === connectionId)
    if (stored) {
      connection = {
        name: stored.name,
        type: stored.type,
        env: stored.env,
        host: stored.host,
        port: stored.port,
        database: stored.database,
        filePath: stored.filePath ?? ''
      }
    }
  }

  return composeCopilotPrompt(input, connection, memoryBlock)
}
