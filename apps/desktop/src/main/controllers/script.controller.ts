import { BrowserWindow, type IpcMain } from 'electron'
import type {
  ScriptExecuteInput,
  ScriptInput,
  ScriptPrepareInput,
  ScriptRunQueryInput
} from '../../shared/api'
import {
  cancelScriptRun,
  deleteScriptDefinition,
  executeScriptRun,
  getScriptRun,
  listScriptDefinitions,
  listScriptRuns,
  prepareScriptRun,
  saveScriptDefinition,
  setScriptEventSink
} from '../services/script.service'

export function registerScriptController(ipc: IpcMain): void {
  // 脚本输出是流式的，事件广播到所有应用窗口
  setScriptEventSink((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('scripts:event', event)
    }
  })

  ipc.handle('scripts:list', () => listScriptDefinitions())
  ipc.handle('scripts:save', (_event, input: ScriptInput) => saveScriptDefinition(input))
  ipc.handle('scripts:remove', (_event, id: string) => deleteScriptDefinition(id))
  ipc.handle('scripts:prepare', (_event, input: ScriptPrepareInput) => prepareScriptRun(input))
  ipc.handle('scripts:execute', (_event, input: ScriptExecuteInput) => executeScriptRun(input))
  ipc.handle('scripts:cancel', (_event, runId: string) => cancelScriptRun(runId))
  ipc.handle('scripts:runs', (_event, input?: ScriptRunQueryInput) => listScriptRuns(input))
  ipc.handle('scripts:runDetail', (_event, runId: string) => getScriptRun(runId))
}
