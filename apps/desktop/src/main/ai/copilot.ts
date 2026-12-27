import type { AiCopilotInput } from '../../shared/api'
import { readConnections } from '../models/connection.repository'
import { CONNECTION_TYPE_LABEL, composeCopilotPrompt, type CopilotConnectionInfo } from './copilot-prompt'
import { buildCopilotSchema } from './copilot-schema'

/** 读取连接元数据并组装 Prompt；不读取任何凭据。 */
export async function buildCopilotPrompt(
  input: AiCopilotInput,
  memoryBlock?: string,
  knowledgeBlock?: string,
  onRelations?: (links:string[]) => void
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

  let schemaBlock: string | null = null
  if (connection && connectionId && input.context?.kind === 'sql') {
    const label = `${connection.database || connection.filePath || '默认库'}（${CONNECTION_TYPE_LABEL[connection.type]}）`
    const hint = [input.text, input.context.sql, input.context.selection].filter(Boolean).join('\n')
    schemaBlock = await buildCopilotSchema(connectionId, label, hint, !!input.context.error || !!input.context.recheck, onRelations)
  }

  return composeCopilotPrompt(input, connection, memoryBlock, schemaBlock, knowledgeBlock)
}
