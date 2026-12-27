import { randomUUID } from 'node:crypto'
import { BrowserWindow, ipcMain, dialog, type IpcMainEvent } from 'electron'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { parsePreferences, preferenceFile, type Preferences, type PreferenceRequest } from '../../shared/preferences'

export function preferenceRequest(change?:PreferenceRequest['change']):Promise<Preferences> {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  if (!window || window.isDestroyed()) throw Error('没有可用窗口')
  const sender = window.webContents
  const id = randomUUID()
  return new Promise((resolve,reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      ipcMain.removeListener('preferences:receipt',receive)
    }
    const receive = (e:IpcMainEvent,key:string,data:Preferences) => {
      if (e.sender !== sender || key !== id) return
      cleanup()
      try { resolve(parsePreferences(preferenceFile(data))) } catch (e) { reject(e) }
    }
    const timer = setTimeout(() => {cleanup();reject(Error('偏好请求超时'))},4000)
    ipcMain.on('preferences:receipt',receive)
    try { sender.send('preferences:request',{id,change,expiresAt:Date.now()+3500}) }
    catch (e) { cleanup();reject(e) }
  })
}
export async function backupPreferences(before:Preferences,check:()=>void) {
  const {filePath,canceled} = await dialog.showSaveDialog({defaultPath:'OpsWharf-preferences.json',filters:[{name:'偏好',extensions:['json']}]})
  if (canceled || !filePath || !/\.json$/i.test(filePath)) throw Error('未选择备份文件')
  const content = preferenceFile(before)
  if (preferenceFile(await preferenceRequest()) !== content) throw Error('偏好已变化')
  check()
  await writeFile(filePath,content,{flag:'wx'})
  return await readFile(filePath,'utf8') === content
}

export async function restorePreferences(before:Preferences,check:()=>void) {
  const result = await dialog.showOpenDialog({title:'恢复本机偏好备份',properties:['openFile'],filters:[{name:'偏好',extensions:['json']}]})
  const file = result.filePaths[0]
  if (result.canceled || !file || !/\.json$/i.test(file) || (await stat(file)).size > 16384) throw Error('文件无效')
  const after = parsePreferences(await readFile(file,'utf8'))
  check()
  const decision = await dialog.showMessageBox({type:'question',message:'确认用以下偏好替换当前值？',detail:preferenceFile(after),
    buttons:['取消','恢复'],defaultId:0,cancelId:0})
  if (decision.response !== 1) throw Error('未确认')
  check()
  const actual = await preferenceRequest({before,after})
  if (preferenceFile(actual) !== preferenceFile(after)) throw Error('恢复后校验失败')
  return actual
}
