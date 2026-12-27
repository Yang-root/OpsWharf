import { app, safeStorage } from 'electron'
import { mkdtemp, readFile, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseDocument } from 'yaml'
import { readJsonFile, writeJsonFile } from './json-file'
import { requireEncryption } from './kube.repository'
import { fileKubectl, type KubectlRunner } from '../connectors/kubectl-runner'
import type { GraphImport, K8sClusterTarget } from '../../shared/contracts/k8s-graph'

interface Config {
  contexts: {name:string; context:{cluster:string; user:string}}[]
  clusters: {name:string; cluster:Record<string,unknown>}[]
  users: {name:string; user:Record<string,unknown>}[]
}
export interface Imported {
  target: K8sClusterTarget
  context: string
  endpoint: string
  config: string
}
function check(v: unknown): asserts v {
  if (!v) throw Error('配置格式无效')
}
const entries = new Map<string, { owner:number; data:Config; expires:number }>()
const contextName = /^[a-zA-Z0-9][a-zA-Z0-9.:_@/-]{0,199}$/
export function parseConfig(text: string): Config {
  check(Buffer.byteLength(text) <= 1048576)
  const doc = parseDocument(text,{uniqueKeys:true})
  check(!doc.errors.length && !doc.warnings.length)
  const data = doc.toJS({maxAliasCount:0})
  check(data?.kind === 'Config' && data.apiVersion === 'v1')
  for (const list of [data.contexts,data.clusters,data.users]) {
    check(Array.isArray(list) && list.length && list.length <= 100 &&
      list.every(r => typeof r?.name === 'string' && contextName.test(r.name)) &&
      new Set(list.map(r => r.name)).size === list.length)
  }
  return data
}

export function selectConfig(data:Config, input: GraphImport): Imported {
  const {namespace,context,env,writable} = input
  check(input.region === undefined || (typeof input.region === 'string' && /^[\w.\u4e00-\u9fff-]{0,48}$/.test(input.region)))
  check(['prod','test','local'].includes(env) && typeof writable === 'boolean' &&
    typeof namespace === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(namespace))
  const selected = data.contexts.find(c => c.name === context)?.context
  const cluster = data.clusters.find(c => c.name === selected?.cluster)?.cluster
  const user = data.users.find(u => u.name === selected?.user)?.user
  check(cluster && user && typeof cluster.server === 'string')
  const endpoint = new URL(cluster.server)
  check(endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password && endpoint.pathname === '/' &&
    !endpoint.hash && !endpoint.search && (!cluster['insecure-skip-tls-verify']))
  check(Object.keys(cluster).every(k => ['server','certificate-authority-data','insecure-skip-tls-verify'].includes(k)))
  check(Object.keys(user).every(k => ['token','client-certificate-data','client-key-data'].includes(k)))
  const inline = (v:unknown) => typeof v === 'string' && /^[\w+/]+={0,2}$/.test(v)
  check(cluster['certificate-authority-data'] === undefined || inline(cluster['certificate-authority-data']))
  check((Object.keys(user).length === 1 && typeof user.token === 'string' && /^[^\s\x00-\x1f]+$/.test(user.token)) ||
    (Object.keys(user).length === 2 && inline(user['client-certificate-data']) && inline(user['client-key-data'])))
  const config = JSON.stringify({kind:'Config',apiVersion:'v1','current-context':context,
    clusters:[{name:'target',cluster:{...cluster,server:endpoint.origin}}],users:[{name:'selected',user}],
    contexts:[{name:context,context:{cluster:'target',user:'selected',namespace}}]})
  return { context, endpoint:endpoint.origin, config,
    target:{ id:'file/' + randomUUID(), name:context, source:'kubeconfig',namespace,env,readOnly:!writable,region:input.region } }
}

export async function chooseConfig(owner:number,path:string) {
  const info = await stat(path)
  check(info.isFile() && info.size <= 1048576)
  const data = parseConfig(await readFile(path,'utf8'))
  for (const [id,item] of entries) if (item.owner === owner) entries.delete(id)
  const ticket = randomUUID()
  entries.set(ticket,{owner,data,expires:Date.now()+120000})
  setTimeout(() => entries.delete(ticket),120000).unref()
  return { ticket, contexts:data.contexts.map(c => c.name) }
}
export function consumeConfig(owner:number,input:GraphImport) {
  const saved = entries.get(input.ticket)
  check(saved && saved.owner === owner && saved.expires > Date.now())
  entries.delete(input.ticket)
  return selectConfig(saved.data,input)
}
const dbPath = () => join(app.getPath('userData'),'k8s-imports.json')
export async function loadImports(): Promise<Imported[]> {
  const encoded = await readJsonFile<string|null>(dbPath(),null)
  if (!encoded) return []
  await requireEncryption()
  const values = JSON.parse((await safeStorage.decryptStringAsync(Buffer.from(encoded,'base64'))).result)
  check(Array.isArray(values))
  return values
}
export async function saveImports(values:Imported[]) {
  await requireEncryption()
  const encoded = await safeStorage.encryptStringAsync(JSON.stringify(values))
  await writeJsonFile(dbPath(),encoded.toString('base64'))
}
export async function withConfig<T>(item: Imported, work:(run:KubectlRunner)=>Promise<T>) {
  const folder = await mkdtemp(join(app.getPath('temp'),'ops-kube-'))
  const path = join(folder,'config')
  try {
    await writeFile(path,item.config,{mode:0o600,flag:'wx'})
    return await work(fileKubectl(path))
  } finally {
    await unlink(path).catch(error => { if(error.code !== 'ENOENT') throw error })
    await rmdir(folder)
  }
}
