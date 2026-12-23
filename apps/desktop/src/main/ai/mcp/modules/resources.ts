import type { ConnectionInput, ConnectionSummary } from '../../../../shared/api'
import type { InfraAction, InfraRead } from '../../../../shared/infra'
import { registeredInfra } from '../../../services/infra.service'
import { infraTargets } from '../../../services/k8s-graph-targets'
import { validateTarget, profileLabel } from '../../../services/infra.model'
import { exportConnections, importConnections, listConnections, removeConnection, saveConnection,
  testConnection, validateConnection } from '../../../services/connection.service'
import { buildStorageRules, normalizeStorageScanInput } from '../../../services/storage-governance.model'
import { insightsService } from '../../../services/insights.service'
import { routeAccessible, topologyState } from '../../../services/incident-topology.service'
import { hash, requireValid, verified, visible, type Capability } from './contract'

function summary(c: ConnectionSummary) {
  return { id:c.id, name:visible(c.name), type:c.type, env:c.env, group:visible(c.group),
    readonly:c.readonly, hasCredential:c.hasSecret || c.hasPrivateKey, updatedAt:c.updatedAt }
}
const infraChanges = ['upload','download','deleteVersion','scale','image','revert'] as const
const infraFields = {
  upload:'', download:' etag version?', deleteVersion:' etag version', scale:' uid replicas',
  image:' uid container image', revert:' jobId'
}

export const resources: Capability[] = [
  { page:'connections', action:'connections.list', params:'', description:'已选连接、分组和凭据状态，不提供密码或地址',
    read:async (_,ctx) => ctx.targets.map(summary) },
  { page:'connections', action:'connections.test', params:'connectionId', description:'仅测试已选连接，使用已保存凭据',
    read:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      const { ok,latencyMs } = await testConnection(c)
      return { id:c.id, ok, latencyMs }
    } },
  { page:'connections', action:'connections.create', admin:true, params:'type name host port username env group? database?',
    description:'新建 ssh/mysql/postgres/redis 只读配置，env 为 local/test/prod，随后打开本地凭据表单',
    prepare:async p => {
      requireValid(!p.group || p.group.length <= 50)
      requireValid(['ssh','mysql','postgres','redis'].includes(p.type) && /^[a-zA-Z0-9_.:-]+$/.test(p.host))
      const input: ConnectionInput = { name:p.name, host:p.host, port:p.port, username:p.username, env:p.env,
        type:p.type, group:p.group, database:p.database ?? '', readonly:true }
      await validateConnection(input)
      requireValid(!(await listConnections()).some(c => c.name === p.name && c.env === p.env), '同环境连接重名，请核对')
      return { before:null, after:input, env:p.env, commit:async () => {
        const saved = await saveConnection(input)
        const found = (await listConnections()).find(c => c.id === saved.id)
        requireValid(found?.updatedAt === saved.updatedAt && !found.hasSecret && !found.hasPrivateKey)
        return verified({ ...summary(found), note:'仅已保存配置。请在本地表单填写凭据并测试，重新选择后方可访问。' }, saved.id)
      } }
    } },
  { page:'connections', action:'connections.edit', params:'connectionId name? group?', description:'修改显示名称或分组。地址和凭据通过本地表单编辑',
    prepare:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      requireValid((p.name || p.group) && (!p.group || p.group.length <= 50))
      const input = { ...c, expectedUpdatedAt:c.updatedAt, name:p.name ?? c.name, group:p.group ?? c.group }
      await validateConnection(input)
      return { before:summary(c), after:{ name:visible(input.name), group:visible(input.group) }, ids:[c.id], commit:async () => {
        const saved = await saveConnection(input)
        const found = (await listConnections()).find(x => x.id === saved.id)
        requireValid(found && found.updatedAt === saved.updatedAt && found.name === input.name && found.group === input.group)
        return verified(summary(found))
      } }
    } },
  { page:'connections', action:'connections.remove', params:'connectionId', description:'删除选定连接与加密凭据，不可撤销，引用此连接的计划将失效',
    prepare:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      return { before:summary(c), after:null, ids:[c.id], commit:async () => {
        await removeConnection(c.id, c.updatedAt)
        requireValid(!(await listConnections()).some(x => x.id === c.id))
        return verified({ removed:c.id })
      } }
    } },
  { page:'connections', action:'connections.export', params:'connectionIds', description:'本地选择保存位置，导出所选连接地址与配置，不含凭据',
    prepare:async (p,ctx) => ({ before:p.connectionIds.map(id => summary(ctx.target(id))), after:'本地 JSON 文件',
      ids:p.connectionIds, commit:async () => {
        const revisions = Object.fromEntries(p.connectionIds.map(id => [id,ctx.target(id).updatedAt]))
        const r = await exportConnections({ ids:p.connectionIds, revisions, check:ctx.check })
        return { verified:r.saved && r.count === p.connectionIds.length, result:{ saved:r.saved, count:r.count } }
      } }) },
  { page:'connections', action:'connections.import', admin:true, params:'', description:'本地选择配置文件，按原服务校验和去重，不导入凭据，可能包含生产配置',
    prepare:async (_,ctx) => {
      const before = (await listConnections()).length
      return { before, after:'仅追加本地选择的有效配置，新增连接不会自动授权', env:'prod', commit:async () => {
        const { imported, skipped } = await importConnections(ctx.check)
        return { verified:imported > 0 && (await listConnections()).length === before + imported, result:{ imported, skipped } }
      } }
    } },
  { page:'storage', action:'storage.rules', params:'connectionId roots maxDepth? activeMinutes? growthDays? logRetentionDays? archiveRetentionDays? largeFileMb? largeFileAgeDays?',
    description:'按页面规则计算扫描范围和保留期，不连接主机',
    read:async (p,ctx) => {
      requireValid(ctx.target(p.connectionId).type === 'ssh')
      return buildStorageRules(normalizeStorageScanInput({ ...p, connectionId:p.connectionId,roots:p.roots }))
    } },
  { page:'storage', action:'storage.policy', params:'connectionId roots maxDepth? activeMinutes? growthDays? logRetentionDays? archiveRetentionDays? largeFileMb? largeFileAgeDays?',
    description:'预填页面本次扫描策略，不创建后台任务，不清理。实际扫描和清理仍用 ops_storage_scan/cleanup',
    prepare:async (p,ctx) => {
      requireValid(ctx.target(p.connectionId).type === 'ssh')
      const policy = normalizeStorageScanInput({ ...p, connectionId:p.connectionId, roots:p.roots })
      return { before:'当前表单', after:policy, ids:[p.connectionId], commit:async () =>
        ({ verified:true, result:'策略已校验，发送至存储治理页面。未扫描或删除。', policy }) }
    } },
  { page:'dependencies', action:'dependencies.refresh', params:'connectionId', description:'重新读取已选连接间的参考关系和已授权拓扑，参考关系不能扩大权限',
    read:async (p,ctx) => {
      const all = await insightsService.relations(ctx.target(p.connectionId).id)
      const selected = new Set(ctx.targets.map(c => c.id))
      return all.flatMap(g => {
        const [,from,to] = JSON.parse(g.key)
        if (!selected.has(from) || (to && !selected.has(to))) return []
        const entries = g.entries.filter(e => e.source === 'reference' || e.agentEligible)
          .map(e => ({ id:e.id, source:e.source, description:visible(e.description), usable:e.agentEligible, stale:!!e.issue }))
        return entries.length ? [{ from, to, entries }] : []
      }).slice(0,50)
    } },
  { page:'topology', action:'topology.refresh', params:'connectionId', description:'刷新已授权服务拓扑及直接关联资源，事件影响继续使用 ops_incident_impact',
    read:async (p,ctx) => {
      const ids = new Set(ctx.targets.map(c => c.id))
      const id = ctx.target(p.connectionId).id
      return (await topologyState()).routes.filter(r => routeAccessible(r,true,() => ids) &&
        [r.connectionId,r.databaseId,r.redisId].includes(id)).slice(0,50)
        .map(({ id,name,project,connectionId,service,databaseId,redisId,revision }) =>
          ({ id,name:visible(name),project,connectionId,service,databaseId,redisId,revision }))
    } },
  { page:'infra', action:'infra.profiles', admin:true, params:'', description:'本机已配置 Kubernetes 与 MinIO/S3 目标，不返回地址和密钥',
    read:async () => (await registeredInfra().profiles()).map(({id,type,env,writable}) => ({id,type,env,writable})) },
  { page:'infra', action:'infra.read', admin:true, params:'profileId kind filter? version?', description:'连通性与资源查询。K8s pods、deployments、events、logs，S3 objects、versions、metadata、governance。gpu 读取 Pod GPU 请求与调度线索',
    read:async p => {
      const gpu = p.kind === 'gpu'
      const request: InfraRead = { profileId:p.profileId, kind:gpu ? 'pods' : p.kind as InfraRead['kind'], filter:p.filter, version:p.version }
      const result = await registeredInfra().read(request)
      const rows = gpu ? result.rows.filter(row => /GPU|nvidia|CUDA/i.test(row.detail)) : result.rows
      return { at:result.at, truncated:rows.length > 50 || !!result.cursor, rows:rows.slice(0,50).map(r => ({
        name:visible(r.name), state:visible(r.state), uid:r.uid, replicas:r.replicas, version:r.version, etag:r.etag,
        warning:r.warning, detail:request.kind === 'metadata' ? undefined : visible(r.detail)
      })) }
    } },
  { page:'infra', action:'infra.jobs', admin:true, params:'profileId', description:'查看本地基础设施变更、验证和接管状态',
    read:async p => (await registeredInfra().jobs()).filter(j => j.profileId === p.profileId).slice(0,30)
      .map(j => ({ id:j.id, action:j.action, name:visible(j.name), state:j.state, startedAt:j.startedAt })) },
  ...infraChanges.map((action): Capability => ({
    page:'infra', action:'infra.' + action, admin:true, params:'profileId name' + infraFields[action],
    description:'本地已配置目标操作，复用基础设施二次差异确认与原生文件选择。删除指定版本不可恢复。',
    prepare:async (p,ctx) => {
      const input = { ...p, action } as unknown as InfraAction
      const target = validateTarget(await infraTargets(),input)
      return { before:{ target:hash(profileLabel(target)), writable:target.writable }, after:input, env:target.env,
        commit:async () => {
          ctx.check()
          const job = await registeredInfra().act(input,ctx.check)
          return { verified:job.state === 'verified', result:{ jobId:job.id, state:job.state } }
        } }
    }
  }))
]
