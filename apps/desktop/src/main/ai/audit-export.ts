import { open, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow, app, dialog } from 'electron'
import type { AiAuditQueryInput, AiAuditRecord, ExportCsvResult } from '../../shared/api'
import {
  buildAuditCsv, filterAuditScope, safeAuditEntry,
  selectAuditEntries,
  type AiAuditEntry
} from './audit-format'

/** 审计文件损坏或历史版本字段缺失时跳过该行，不影响其余记录。 */
function parseAuditLines(text: string): AiAuditEntry[] {
  const entries: AiAuditEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const value = JSON.parse(trimmed) as Record<string, unknown>
      if (!value || typeof value !== 'object') continue
      if (typeof value.at !== 'string' || typeof value.tool !== 'string') continue
      if(!['agent','user','diagnosis'].includes(String(value.source)) || !['ok','error'].includes(String(value.status))) continue
      entries.push(safeAuditEntry(value as unknown as AiAuditEntry))
    } catch {
      // 跳过损坏行
    }
  }
  return entries
}

function auditPath(): string {
  return join(app.getPath('userData'), 'ai-audit.jsonl')
}

export async function readAuditEntries(): Promise<AiAuditEntry[]> {
  try {
    return parseAuditLines(await readFile(auditPath(), 'utf8'))
  } catch (error) {
    if((error as NodeJS.ErrnoException).code==='ENOENT') return []
    throw Error('无法读取审计文件，请核对本机目录权限')
  }
}

/** 指标只读取尾部，避免打开治理面板时加载整个历史文件。 */
export async function readAuditSample() {
  const file=await open(auditPath(),'r').catch(error=>{
    if(error.code==='ENOENT') return null
    throw Error('无法读取审计文件')
  })
  if(!file) return {entries:[],partial:false}
  try {
    const {size}=await file.stat()
    const offset=Math.max(0,size-4*1024*1024)
    const data=Buffer.alloc(size-offset)
    const {bytesRead}=await file.read(data,0,data.length,offset)
    const text=data.toString('utf8',0,bytesRead)
    const body=offset?text.replace(/^[^\n]*(?:\n|$)/,''):text
    const entries=parseAuditLines(body)
    return {entries,partial:offset>0 || bytesRead<data.length || entries.length!==body.split(/\r?\n/).filter(row=>row.trim()).length}
  } finally {await file.close()}
}

/** 供审计查看器使用：按会话过滤，返回最近 N 条。 */
export async function listAiAudit(input?: AiAuditQueryInput): Promise<AiAuditRecord[]> {
  return selectAuditEntries(await readAuditEntries(), input)
}

/** 导出 AI 与本地写操作审计为 CSV；无文件时导出仅含表头。 */
export async function exportAiAudit(input?:AiAuditQueryInput): Promise<ExportCsvResult> {
  const entries = filterAuditScope(await readAuditEntries(),input)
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
  await writeFile(result.filePath, `\ufeff${buildAuditCsv(entries)}`, 'utf8')
  return { saved: true, path: result.filePath }
}
