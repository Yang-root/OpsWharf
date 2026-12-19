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

/** 连接类型的中文名，供结构段等其他模块复用。 */
export const CONNECTION_TYPE_LABEL = TYPE_LABEL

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
  memoryBlock?: string,
  schemaBlock?: string | null,
  knowledgeBlock?: string
): string {
  const sections: string[] = [
    '你是运维工作台的 Copilot：默认帮用户写只读 SQL；也可以回答服务器、容器与数据库的操作知识问题，依据下方「知识库参考」与通用运维知识给出步骤并标注来源。你不连接任何服务器、不调用工具，无法读取实时状态，也不能执行任何操作。'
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
  sections.push(
    schemaBlock?.trim()
      ? schemaBlock
      : [
          '## 数据库结构',
          connection
            ? '- 未获取到表结构（权限不足或读取失败）。不要臆造表名与字段，信息不足时先说明需要哪张表。'
            : '- 未关联具体连接，无法核实表名与字段。只按用户问题中明确出现的表来写，不确定处注明假设。'
        ].join('\n')
  )
  if (knowledgeBlock) sections.push(knowledgeBlock)
  if (memoryBlock) sections.push(memoryBlock)
  sections.push(`## 用户请求\n${maskSensitive(input.text.trim())}`)
  sections.push(
    [
      '## 输出要求',
      '1. 正文用不超过 3 行给出思路或结论；信息不足时直接说明缺少什么。',
      '2. 需要查询时，在唯一的 ```sql 代码块中给出单条可直接执行的只读 SQL；应用会自动执行并展示结果。',
      '3. 正文不要重复 SQL，不要罗列、编造或复述查询结果数据行，也不要输出数据表格。',
      '4. 不要声称已执行，不要输出写命令或提权命令，不要调用工具；需要变更或读取实时状态时，说明由 Agent 模式或工作台执行。',
      '5. 问题与 SQL 无关时不要输出 sql 代码块；回答控制在 8 行以内，只保留与问题直接相关的三条以内动作。',
      '6. 引用知识库时只给一行「来源：《手册名》章节」，不要复述手册目录或全部可能原因；资料没有覆盖的内容不要编造。',
      '## SQL 规范',
      '7. 显式列出需要的字段，禁止 SELECT *（用户明确要求全字段或 COUNT(*) 除外）；多表查询用短别名限定字段。',
      '8. 每个字段都给中文别名，别名取字段注释，其次按业务含义翻译，不得用拼音：`o.amount AS `订单金额``。',
      '9. 标识符按方言引用：MySQL 用反引号，PostgreSQL / SQLite 用双引号；中文别名一律加引号。',
      '10. 聚合查询的 GROUP BY 必须覆盖所有非聚合字段；过滤聚合结果用 HAVING。',
      '11. 时间与范围条件保持可索引（>= / <），不要对字段套函数（如 DATE(created_at)）。',
      '12. 只查询需要的时间窗与行数：默认 ORDER BY 后 LIMIT 200，统计类查询除外。'
    ].join('\n')
  )

  return sections.join('\n\n')
}
