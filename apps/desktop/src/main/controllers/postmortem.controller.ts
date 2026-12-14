import type { IpcMain } from 'electron'
import type {
  PostmortemGenerateInput,
  PostmortemKnowledgeQueryInput,
  PostmortemQueryInput,
  PostmortemReviewInput
} from '../../shared/api'
import {
  createPostmortemDraft,
  getPostmortemDetail,
  listPostmortemKnowledge,
  listPostmortems,
  reviewPostmortem
} from '../services/postmortem.service'

export function registerPostmortemController(ipc: IpcMain): void {
  ipc.handle('postmortem:create', (_event, input: PostmortemGenerateInput) =>
    createPostmortemDraft(input)
  )
  ipc.handle('postmortem:list', (_event, input?: PostmortemQueryInput) =>
    listPostmortems(input)
  )
  ipc.handle('postmortem:detail', (_event, draftId: string) => getPostmortemDetail(draftId))
  ipc.handle('postmortem:review', (_event, input: PostmortemReviewInput) =>
    reviewPostmortem(input)
  )
  ipc.handle('postmortem:knowledge', (_event, input?: PostmortemKnowledgeQueryInput) =>
    listPostmortemKnowledge(input)
  )
}
