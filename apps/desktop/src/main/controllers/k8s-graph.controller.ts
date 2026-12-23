import { dialog, type IpcMain } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { GraphImport } from '../../shared/contracts/k8s-graph'
import { appendAiAudit } from '../ai/audit'
import { chooseConfig, consumeConfig, loadImports, saveImports, withConfig } from '../models/k8s-graph-config'
import { loadCluster, removeClusterRef } from '../models/kube.repository'
import { clearGraphCache, graphSnapshot, infraTargets, localProbe, localProfile, sshGraphTarget } from '../services/k8s-graph-targets'
import { withDeploymentLock } from '../services/deployment-lock'
import { ensure, InfraError } from '../services/infra.model'
import { KubectlError } from '../connectors/kubectl-runner'

const confirm = async (message:string,detail:string) => (await dialog.showMessageBox({
  type:'warning',title:'OpsWharf · 集群纳管',message,detail,buttons:['取消','确认'],defaultId:0,cancelId:0
})).response === 1

let editing = false
async function edit(action:string, work:()=>Promise<boolean>) {
  ensure(!editing,'已有纳管操作进行中')
  editing = true
  const started = Date.now()
  let done = false
  try {
    done = await work()
    if (done) clearGraphCache()
    return done
  } catch (error) {
    if (error instanceof InfraError || error instanceof KubectlError) throw error
    throw Error('无法更新集群引用，请核对系统加密和配置文件')
  } finally {
    editing = false
    await appendAiAudit({source:'user',tool:'k8sGraph:' + action,status:done?'ok':'error',
      at:new Date().toISOString(),durationMs:Date.now()-started,args:'{}'})
  }
}

export function registerGraph(ipc:IpcMain) {
  ipc.handle('k8sGraph:snapshot',() => graphSnapshot())
  ipc.handle('k8sGraph:refresh',() => graphSnapshot(true))
  ipc.handle('k8sGraph:choose',async (event,local: boolean) => {
    try {
      const path = local === true ? join(homedir(),'.kube','config') :
        (await dialog.showOpenDialog({title:'选择可信 kubeconfig',properties:['openFile']})).filePaths[0]
      return path ? await chooseConfig(event.sender.id,path) : null
    } catch { throw Error('无法读取 kubeconfig，请选择不超过 1 MiB 的有效配置文件') }
  })
  ipc.handle('k8sGraph:add',(event,input:GraphImport) => edit('add',async () => {
    const item = consumeConfig(event.sender.id,input)
    const info = [item.context,item.endpoint,input.namespace,input.env,input.writable?'允许审批变更':'只读'].join(' · ')
    const targets = await infraTargets()
    ensure(!targets.some(t => t.type === 'k8s' && t.scope === input.namespace &&
      (t.endpoint === item.endpoint || t.context === item.context)), '目标或 context 已纳管，请勿重复导入')
    if (!await confirm('使用所选凭据测试并加密纳管此集群？',info)) return false
    if (input.env === 'prod' && input.writable && !await confirm('允许生产目标发起审批变更？',info)) return false
    await withConfig(item,run => localProbe(localProfile(item),run,async scoped => {
      const version = JSON.parse(await scoped(['version','-o','json'],8000))
      const nodes = JSON.parse(await scoped(['get','nodes','-o','json'],8000))
      ensure(version?.serverVersion?.gitVersion && Array.isArray(nodes?.items),'未能确认 API Server 与节点权限')
    }))
    const current = await loadImports()
    await saveImports([...current,item])
    return true
  }))
  ipc.handle('k8sGraph:remove',(_event,id:string) => edit('remove',async () => {
    ensure(typeof id === 'string','集群编号无效')
    if (id.startsWith('ssh/')) {
      const connectionId = id.split('/')[1]
      return withDeploymentLock(connectionId,async () => {
        const store = await loadCluster(connectionId)
        ensure(store && sshGraphTarget(store,'').id === id,'目标已变化')
        if (!await confirm('移除 SSH 集群引用和本地发布恢复记录？',id + ' · ' + store.ref.context + ' · ' +
          store.ref.scope + '\n不删除 SSH 连接或服务器资源。')) return false
        await removeClusterRef(connectionId)
        return true
      })
    }
    const values = await loadImports()
    const item = values.find(i => i.target.id === id)
    ensure(item,'环境变量目标请在本机配置中管理')
    if (!await confirm('移除本地加密配置？',item.context + ' · ' + item.endpoint + '\n不删除服务器资源。')) return false
    await saveImports(values.filter(v => v !== item))
    return true
  }))
}
