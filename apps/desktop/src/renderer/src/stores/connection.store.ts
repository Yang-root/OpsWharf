import { create } from 'zustand'
import type {
  ConnectionExportResult,
  ConnectionImportResult,
  ConnectionInput,
  ConnectionSummary
} from '@shared/api'

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

interface ConnectionState {
  items: ConnectionSummary[]
  loaded: boolean
  error: string | null
  load: () => Promise<void>
  save: (input: ConnectionInput) => Promise<ConnectionSummary>
  remove: (id: string) => Promise<void>
  exportConfig: () => Promise<ConnectionExportResult>
  importConfig: () => Promise<ConnectionImportResult>
}

export const useConnectionStore = create<ConnectionState>((set, get) => ({
  items: [],
  loaded: false,
  error: null,
  load: async () => {
    try {
      const items = await window.api.connections.list()
      set({ items, loaded: true, error: null })
    } catch (error) {
      set({ loaded: true, error: toMessage(error) })
    }
  },
  save: async (input) => {
    try {
      return await window.api.connections.save(input)
    } finally {
      await get().load()
    }
  },
  remove: async (id) => {
    try {
      await window.api.connections.remove(id)
    } finally {
      await get().load()
    }
  },
  exportConfig: () => window.api.connections.exportConfig(),
  importConfig: async () => {
    const result = await window.api.connections.importConfig()
    if (result.imported > 0) await get().load()
    return result
  }
}))
