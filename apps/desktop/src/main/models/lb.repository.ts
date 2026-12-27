import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import { readJsonFile, writeJsonFile } from './json-file'
import { requireEncryption } from './kube.repository'
import type { Binding, LoadBalancerSpec } from '../services/load-balancer.model'
import type { KubePreview,KubeUndo } from '../services/lb-kube'

export interface LbChange {
  bindings:Binding[]
  spec:LoadBalancerSpec
  previous?:LoadBalancerSpec
  parent?:string
  kube?:KubePreview
  before:string
  after:string
}
export interface LbRun extends LbChange {
  runId:string
  approvalId:string
  planHash:string
  undo:KubeUndo
  status:'pending'|'succeeded'|'manual_takeover'|'rolled_back'|'superseded'
  at:number
  evidence?:unknown
}
function file(id:string) {
  if(!/^[a-f0-9-]{36}$/.test(id)) throw Error('运行编号无效')
  return join(app.getPath('userData'),'lb-runs',id+'.json')
}
export async function saveLb(run:LbRun) {
  await requireEncryption()
  const data=await safeStorage.encryptStringAsync(JSON.stringify(run))
  await writeJsonFile(file(run.runId),data.toString('base64'))
}
export async function readLb(id:string):Promise<LbRun> {
  const raw=await readJsonFile<string|null>(file(id),null)
  if(!raw) throw Error('未找到原负载均衡记录')
  await requireEncryption()
  const run=JSON.parse((await safeStorage.decryptStringAsync(Buffer.from(raw,'base64'))).result)
  if(run.runId!==id) throw Error('负载均衡记录异常')
  return run
}
