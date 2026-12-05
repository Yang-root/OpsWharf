import type { AiCopilotInput, ConnectionType, Environment } from '../../shared/api'
import { maskSensitive } from './mask'

/** 单段上下文上限，避免长 SQL 撑爆模型上下文。 */
export const MAX_CONTEXT_CHARS = 4000

const ENV_LABEL: Record<Environment, string> = {
  prod: '生产',
  test: '测试',
  local: '本地'
}

const TYPE_LABEL: Record<ConnectionType, string> = {
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
  redis: 'Redis',
  ssh: 'SSH',
  sqlite: 'SQLite',
  mongodb: 'MongoDB'
}

export interface CopilotConnectionInfo {
  name: string
  type: ConnectionType
  env: Environment
  host: string
  port: number
  database: string
  /** SQLite 数据库文件路径；其他类型为空 */
  filePath?: string
}

function truncate(text: string): string {
  if (text.length <= MAX_CONTEXT_CHARS) return text
  return `${text.slice(0, MAX_CONTEXT_CHARS)}\n-- （上下文已截断）`
}

function connectionBlock(connection: CopilotConnectionInfo): string {
  const header = `- 连接：${connection.name}（${TYPE_LABEL[connection.type]}，${ENV_LABEL[connection.env]}）`
  if (connection.type === 'sqlite') {
    return [header, `- 文件：${connection.filePath || '未指定'}`].join('\n')
  }
  return [
    header,
    `- 地址：${connection.host}:${connection.port}`,
    `- 数据库：${connection.database || '未指定'}`
  ].join('\n')
}

/**
 * 组装 Copilot Prompt。
 * 只接收连接元数据；调用方不得传入密码、私钥等凭据。
 */
export function composeCopilotPrompt(
  input: AiCopilotInput,
  connection: CopilotConnectionInfo | null,
  memoryBlock?: string
): string {
  const sections: string[] = [
    '你是运维工作台的 SQL Copilot。应用会自动把只读 SQL 写入当前连接的 SQL Tab 并执行，完整结果显示在工作区结果表；你自己不具备工具执行能力，不会调用任何工具。'
  ]

  const contextLines: string[] = []
  if (connection) contextLines.push(connectionBlock(connection))
  else contextLines.push('- 连接：未关联具体连接')

  const sql = input.context?.sql?.trim()
  if (sql) {
    contextLines.push(`- 当前编辑器 SQL：\n\`\`\`sql\n${truncate(maskSensitive(sql))}\n\`\`\``)
  }

  const selection = input.context?.selection?.trim()
  if (selection) {
    contextLines.push(`- 选中片段：\n\`\`\`sql\n${truncate(maskSensitive(selection))}\n\`\`\``)
  }

  if (input.context?.error) {
    contextLines.push(`- 最近一次执行错误：\n${truncate(maskSensitive(input.context.error))}`)
  }

  sections.push(`## 当前上下文（已脱敏）\n${contextLines.join('\n')}`)
  if (memoryBlock) sections.push(memoryBlock)
  sections.push(`## 用户请求\n${maskSensitive(input.text.trim())}`)
  sections.push(
    [
      '## 输出要求',
      '1. 正文用不超过 3 行给出思路或结论；信息不足时直接说明缺少什么。',
      '2. 需要查询时，在唯一的 ```sql 代码块中给出单条可直接执行的只读 SQL；应用会自动执行并展示结果。',
      '3. 正文不要重复 SQL，不要罗列、编造或复述查询结果数据行，也不要输出数据表格。',
      '4. 不要声称已执行，不要输出 shell 命令，不要调用工具。'
    ].join('\n')
  )

  return sections.join('\n\n')
}
