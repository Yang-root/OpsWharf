import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { formatAuditLine, type AiAuditEntry } from './audit-format'

/** 追加审计记录；失败不阻断工具调用。 */
export async function appendAiAudit(entry: AiAuditEntry): Promise<void> {
  try {
    const dir = app.getPath('userData')
    await mkdir(dir, { recursive: true })
    await appendFile(join(dir, 'ai-audit.jsonl'), formatAuditLine(entry), 'utf8')
  } catch (error) {
    console.error('AI 审计写入失败', error instanceof Error ? error.message : error)
  }
}

export { formatAuditLine, summarizeAuditArgs, type AiAuditEntry } from './audit-format'
