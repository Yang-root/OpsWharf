import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow, app, dialog } from 'electron'
import type { ExportCsvResult } from '../../shared/api'
import { buildAuditCsv, type AiAuditEntry } from './audit-format'

/** 审计文件损坏或历史版本字段缺失时跳过该行，不影响其余记录导出。 */
function parseAuditLines(text: string): AiAuditEntry[] {
  const entries: AiAuditEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const value = JSON.parse(trimmed) as Record<string, unknown>
      if (!value || typeof value !== 'object') continue
      if (typeof value.at !== 'string' || typeof value.tool !== 'string') continue
      entries.push(value as unknown as AiAuditEntry)
    } catch {
      // 跳过损坏行
    }
  }
  return entries
}

/** 导出 AI 与本地写操作审计为 CSV；无文件时导出仅含表头。 */
export async function exportAiAudit(): Promise<ExportCsvResult> {
  const file = join(app.getPath('userData'), 'ai-audit.jsonl')
  let text = ''
  try {
    text = await readFile(file, 'utf8')
  } catch {
    text = ''
  }

  const stamp = new Date().toISOString().slice(0, 10)
  const options = {
    defaultPath: `ai-audit-${stamp}.csv`,
    filters: [{ name: 'CSV', extensions: ['csv'] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const result = focused
    ? await dialog.showSaveDialog(focused, options)
    : await dialog.showSaveDialog(options)

  if (result.canceled || !result.filePath) return { saved: false }

  // 带 BOM，Excel 打开中文不乱码
  await writeFile(result.filePath, `\ufeff${buildAuditCsv(parseAuditLines(text))}`, 'utf8')
  return { saved: true, path: result.filePath }
}
