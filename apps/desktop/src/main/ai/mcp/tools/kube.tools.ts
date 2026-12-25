import type { KubeAction, KubeRequest } from '../../../../shared/infra'
import { loadCluster } from '../../../models/kube.repository'
import { kubeRequest, kubeWrites } from '../../../services/kube.service'
import { computeChangePlanHash, sha256Hex } from '../../../services/change-preview.model'
import { redactParamsForHash } from '../../../services/change-preview.adapters'
import { assertInScope } from '../../scope'
import { isWriteToolDenied } from '../../governance.model'
import type { OpsToolContext } from './context'
import type { McpToolDefinition } from '../server'
import { CONNECTION_ID, requiredString } from './helpers'

const string = { type: 'string' }
const bool = { type: 'boolean' }
const execution = { planId: string, planHash: string }
const definitions: [KubeAction, string, string, Record<string, unknown>, string[]?][] = [
  ['clusterPlan','cluster_plan','只读预检已准备安装材料的独立 SSH 测试机，生成单节点 k3s 计划。',{}],
  ['create','cluster_create','审批并执行已生成的单节点 k3s 计划，通过节点验证后只读纳管。',execution],
  ['import','cluster_import','审批纳管本 SSH 目标的可信默认 kubeconfig 引用。k3s=true 使用 k3s 内置配置。仅用户明确要求可写时设置 writable。', { namespace:string, k3s:bool, writable:bool },['namespace']],
  ['workloadPlan','workload_plan','对已纳管命名空间生成服务端预检计划。仅单个 apps/v1 Deployment YAML，显式 namespace、replicas、app 标签与名称相同，容器只含 name、带版本的 image 和可选 containerPort 列表。不得传凭据。',{ manifest:string }],
  ['apply','workload_apply','单次审批并发布工作负载，核对 rollout 和 Pod 就绪状态。',execution],
  ['rollback','workload_rollback','按最新发布的 runId 核对当前 UID、代次与清单，单独审批恢复上一份清单。',{ runId:string }],
  ['status','status','只读查询纳管命名空间的当前资源和最近发布编号。',{ kind:{ type:'string', enum:['pods','deployments','services','ingresses','statefulsets','daemonsets','jobs','persistentvolumeclaims'] } },[]],
  ['events','events','只读查询当前命名空间的事件摘要。',{}],
  ['logs','logs','只读查询精确 Pod 名的受限脱敏日志。',{ pod:string }]
]

export function createKubeTools({ options, guarded, guardedWrite }: OpsToolContext): McpToolDefinition[] {
  return definitions.map(([action,suffix,description,fields,required = Object.keys(fields)]) => {
    const name = 'ops_k8s_' + suffix
    const properties = { connectionId: CONNECTION_ID, ...fields }
    const write = kubeWrites.has(action)
    const handler = async (args: Record<string, unknown>, mark?: (decision: 'allowed' | 'denied') => void) => {
      if (Object.keys(args).some(k => !Object.hasOwn(properties,k)) || required.some(k => !Object.hasOwn(args,k))) {
        throw Error('无效的 Kubernetes 工具参数')
      }
      const connectionId = requiredString(args,'connectionId')
      const revision = options.scopeRevision?.(connectionId)
      const signal = options.taskSignal?.()
      if (!revision || !signal) throw Error('请先明确授权 SSH 目标')
      const input = { ...args, action, connectionId, revision } as KubeRequest
      // P2：ops_k8s_cluster_import 写路径精确 noop 短路（已按相同命名空间与读写模式纳管）
      if (action === 'import') {
        const existing = await loadCluster(connectionId).catch(() => null)
        if (
          existing &&
          existing.ref.scope === args.namespace &&
          existing.ref.writable === (args.writable === true) &&
          existing.ref.k3s === (args.k3s === true)
        ) {
          const hash = computeChangePlanHash({
            tool: name,
            connectionId,
            fullTargetRevision: revision,
            normalizedParams: redactParamsForHash(args),
            observedBaselineDigest: sha256Hex([existing.ref.scope, existing.ref.writable, existing.ref.k3s]),
            expectedStateDigest: sha256Hex([args.namespace, args.writable === true, args.k3s === true]),
            domainPlanHash: null
          })
          return {
            status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true,
            tool: name, connectionId, target: String(args.namespace),
            evidenceRef: `kube:${connectionId}`, planHash: hash, previewHash: hash,
            message: `集群命名空间 ${String(args.namespace)} 已按相同配置纳管，本次未重复变更。`,
            idempotency: { checked: true, alreadySatisfied: true, confidence: 'exact', reason: '目标连接已以相同配置纳管', evidenceRef: `kube:${connectionId}` }
          }
        }
      }
      return kubeRequest(input, {
        signal,
        check() {
          assertInScope(options.scope(),connectionId)
          const policy = options.getPolicy?.()
          if (signal !== options.taskSignal?.() || revision !== options.scopeRevision?.(connectionId) ||
            (write && (options.taskWriteBlock?.() || (policy && isWriteToolDenied(policy,name))))) {
            throw Error('目标或任务授权已变化')
          }
        },
        async approve(detail, deploymentEnv, deploymentApprovalId) {
          if (!write) return false
          const allowed = await options.requestApproval({ connectionId, kind:'execute', title: 'Kubernetes · ' + name,
            detail, deploymentEnv, deploymentApprovalId })
          mark?.(allowed ? 'allowed' : 'denied')
          return allowed
        }
      })
    }
    return { name, description, ...(write && { write: true }),
      inputSchema: { type:'object', properties, required:['connectionId',...required], additionalProperties:false },
      handler: write ? guardedWrite(name,handler) : guarded(name,handler) }
  })
}
