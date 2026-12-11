import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { BrowserWindow, dialog, type IpcMain, type OpenDialogOptions } from 'electron'
import type {
  KnowledgeImportResult,
  KnowledgeLibraryQueryInput,
  KnowledgeMetadataInput,
  KnowledgeSearchInput
} from '../../shared/api'
import {
  getKnowledgeDocument,
  importMarkdownKnowledge,
  listKnowledgeLibrary,
  removeKnowledgeDocument,
  searchKnowledge,
  updateKnowledgeMetadata
} from '../services/knowledge.service'
import { KNOWLEDGE_MAX_MARKDOWN_BYTES } from '../services/knowledge.model'

const MARKDOWN_FILTERS = [
  { name: 'Markdown 手册', extensions: ['md', 'markdown'] },
  { name: '所有文件', extensions: ['*'] }
]

export function registerKnowledgeController(ipc: IpcMain): void {
  ipc.handle('knowledge:library', (_event, input?: KnowledgeLibraryQueryInput) =>
    listKnowledgeLibrary(input)
  )
  ipc.handle('knowledge:detail', (_event, documentId: unknown) => {
    if (typeof documentId !== 'string') throw new Error('文档 ID 不合法')
    return getKnowledgeDocument(documentId)
  })
  ipc.handle('knowledge:search', (_event, input: KnowledgeSearchInput) => searchKnowledge(input))
  ipc.handle('knowledge:pickImport', async (): Promise<KnowledgeImportResult> => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options: OpenDialogOptions = {
      title: '导入 Markdown 手册',
      properties: ['openFile'],
      filters: MARKDOWN_FILTERS
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) {
      return { cancelled: true, warnings: [] }
    }

    const filePath = result.filePaths[0]
    const info = await stat(filePath)
    if (info.size > KNOWLEDGE_MAX_MARKDOWN_BYTES) {
      throw new Error(
        `Markdown 文件不能超过 ${Math.floor(KNOWLEDGE_MAX_MARKDOWN_BYTES / 1024)} KB`
      )
    }
    const content = await readFile(filePath, 'utf8')
    const imported = await importMarkdownKnowledge({
      fileName: basename(filePath),
      sourcePath: filePath,
      content
    })
    return { cancelled: false, document: imported.document, warnings: imported.warnings }
  })
  ipc.handle('knowledge:update', (_event, input: KnowledgeMetadataInput) =>
    updateKnowledgeMetadata(input)
  )
  ipc.handle('knowledge:remove', (_event, documentId: unknown) => {
    if (typeof documentId !== 'string') throw new Error('文档 ID 不合法')
    return removeKnowledgeDocument(documentId)
  })
}
