import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { join } from 'node:path'
import type { HandoverNote } from '../../shared/api'
import { readJsonFile, writeJsonFile } from '../models/json-file'
import { withConfigLock } from '../models/config-lock'

const file = () => join(app.getPath('userData'),'handover-notes.json')
export async function listNotes():Promise<HandoverNote[]> {
  const rows = await readJsonFile<HandoverNote[]>(file(),[])
  if (!Array.isArray(rows) || rows.some(n => !n?.id || !n.revision || !n.connectionId || typeof n.content !== 'string')) {
    throw Error('交接事项文件无效')
  }
  return rows
}

export function saveNote(input:Pick<HandoverNote,'connectionId'|'content'|'dueAt'|'evidenceRef'>,
  previous:HandoverNote | undefined, confirm:boolean, check:()=>void) {
  return withConfigLock('handover', async () => {
    const rows = await listNotes()
    const current = rows.find(n => n.id === previous?.id)
    if (current?.revision !== previous?.revision || current?.confirmedAt || (confirm && !current) ||
      (current && current.connectionId !== input.connectionId)) throw Error('交接事项已变化')
    if (!current && rows.length >= 500 && !rows.some(n => n.confirmedAt)) throw Error('待办已满')
    const now = new Date().toISOString()
    const value:HandoverNote = { ...input,id:current?.id ?? randomUUID(),revision:randomUUID(),
      updatedAt:now,confirmedAt:confirm ? now : undefined }
    const next = [value,...rows.filter(n => n.id !== value.id)]
    if (next.length > 500) next.splice(next.length - 1 - [...next].reverse().findIndex(n => !!n.confirmedAt),1)
    check()
    await writeJsonFile(file(),next)
    return value
  })
}
