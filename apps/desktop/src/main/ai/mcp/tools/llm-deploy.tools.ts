import type { McpToolDefinition } from '../server'
import type { OpsToolContext } from './context'
import { assertInScope } from '../../scope'
import { findDeniedWriteTools } from '../../governance.model'
import { PreApprovalBlockedError } from '../../../services/change-preview.model'
import {
  applyLlmDeploy,
  getLlmLogs,
  getLlmStatus,
  planLlmDeploy,
  probeLlmHost,
  registerLlmProvider,
  rollbackLlmDeploy,
  stopLlmDeploy,
  uninstallLlmDeploy,
  verifyLlmDeploy
} from '../../../services/llm-deploy.service'
import { assertOnlyKeys, assertPositiveInt } from '../../../services/llm-deploy.model'
import { getLlmDeployRecord } from '../../../models/llm-deploy.repository'
import { computeChangePlanHash, sha256Hex } from '../../../services/change-preview.model'
import { redactParamsForHash } from '../../../services/change-preview.adapters'
import { CONNECTION_ID, requiredString } from './helpers'

type Args = Record<string, unknown>

const FRAMEWORK = { type: 'string', enum: ['ollama', 'vllm'] }
const ACCELERATOR = { type: 'string', enum: ['auto', 'cpu', 'gpu'] }
const MODEL_SOURCE = { type: 'string', enum: ['huggingface', 'modelscope', 'offline', 'ollama'] }
const PORT = { type: 'integer', minimum: 1, maximum: 65535 }

export function createLlmDeployTools({
  options,
  guarded,
  guardedWrite
}: OpsToolContext): McpToolDefinition[] {
  function current(args: Args) {
    const connectionId = requiredString(args, 'connectionId')
    assertInScope(options.scope(), connectionId)
    const revision = options.scopeRevision?.(connectionId)
    const signal = options.taskSignal?.()
    if (!revision || !signal || signal.aborted) {
      throw new Error('授权目标或任务已失效，请重新选择 SSH 范围')
    }
    return { connectionId, revision, signal }
  }

  function writeGuard(toolName: string, args: Args, extraDenied: readonly string[] = []) {
    const base = current(args)
    const check = (includesRollback = false) => {
      const active = current(args)
      if (
        active.signal !== base.signal ||
        active.revision !== base.revision ||
        options.taskWriteBlock?.()
      ) {
        throw new Error('任务、权限或目标修订已变化，请重新规划')
      }
      const policy = options.getPolicy?.()
      const denied = findDeniedWriteTools(policy, toolName, args, { includesRecovery: includesRollback })
      const extraHit = policy ? extraDenied.filter((n) => policy.deniedWriteTools.includes(n)) : []
      if (denied.length > 0 || extraHit.length > 0) {
        throw new PreApprovalBlockedError('policy_denied', '本地治理策略已禁用该大模型写操作')
      }
    }
    check()
    return { ...base, check }
  }

  function makeApprover(
    connectionId: string,
    mark: (approval: 'allowed' | 'denied') => void
  ) {
    return async (req: {
      title: string
      detail: string
      approvalId: string
      env: import('../../../../shared/api').Environment
      highRisk: boolean
    }) => {
      const allowed = await options.requestApproval({
        title: req.title,
        detail: req.detail,
        connectionId,
        kind: 'execute',
        deploymentApprovalId: req.approvalId,
        deploymentEnv: req.env,
        ...(req.highRisk ? { highRisk: true as const } : {})
      })
      mark(allowed ? 'allowed' : 'denied')
      return allowed
    }
  }

  return [
    {
      name: 'ops_llm_probe',
      description:
        '只读预检授权 SSH 主机的大模型部署条件：OS、Docker、NVIDIA GPU/卡数/驱动/显存、nvidia-container-toolkit、磁盘、端口及白名单源或离线目录。vLLM 无 GPU 或多卡超限时直接阻断。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId', 'framework'],
        properties: {
          connectionId: CONNECTION_ID,
          framework: FRAMEWORK,
          accelerator: ACCELERATOR,
          port: PORT,
          modelSource: MODEL_SOURCE,
          offlineModelDir: { type: 'string', description: '离线模型绝对路径，modelSource=offline 时必填' },
          modelCacheRoot: { type: 'string', description: '受管缓存根目录，默认 $HOME/.opswharf-llm' },
          minDiskGiB: { type: 'integer', minimum: 1, maximum: 10000 },
          minVramMiB: { type: 'integer', minimum: 512, maximum: 1048576 },
          tensorParallelSize: { type: 'integer', minimum: 1, maximum: 16, description: '仅 vLLM，核对不超过实测 GPU 数量' },
          hfMirror: { type: 'string', description: '仅允许内置白名单 HTTPS 镜像站点（如 https://hf-mirror.com）' },
          hostTokenFile: { type: 'string', description: '可选前置校验远端 $HOME 内既有 0600 私有仓库 token 文件' }
        }
      },
      handler: guarded('ops_llm_probe', async (input) => {
        const { revision, signal } = current(input)
        return probeLlmHost(input, revision, signal)
      })
    },
    {
      name: 'ops_llm_plan',
      description:
        '只读生成大模型受管 Docker 部署计划，返回 5 分钟有效计划编号与哈希。一期仅允许 bindHost=127.0.0.1，startupTimeoutSec 上限 720 秒，禁止 :latest 镜像。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId', 'serviceName', 'framework', 'model', 'modelSource', 'port'],
        properties: {
          connectionId: CONNECTION_ID,
          serviceName: { type: 'string', description: '受管服务名，小写字母/数字/-/_，1–48 字符' },
          framework: FRAMEWORK,
          accelerator: ACCELERATOR,
          image: { type: 'string', description: '可选固定标签或 @sha256 镜像，禁止 :latest' },
          model: { type: 'string', description: '模型标识，如 qwen2.5:7b 或 Qwen/Qwen2.5-7B-Instruct' },
          servedModelName: { type: 'string', description: '仅 vLLM 允许自定义对外模型名；Ollama 禁止传入' },
          modelSource: MODEL_SOURCE,
          offlineModelDir: { type: 'string' },
          modelCacheRoot: { type: 'string' },
          port: PORT,
          bindHost: { type: 'string', enum: ['127.0.0.1'], description: '一期仅允许 127.0.0.1，全面禁止 0.0.0.0' },
          hfMirror: { type: 'string' },
          hostTokenFile: { type: 'string', description: '可选远端 $HOME 内既有 0600 私有仓库 token 文件路径，仅只读挂载临时拉取容器' },
          params: {
            type: 'object',
            additionalProperties: false,
            properties: {
              tensorParallelSize: { type: 'integer', minimum: 1, maximum: 16 },
              gpuMemoryUtilization: { type: 'number', minimum: 0.1, maximum: 0.98 },
              maxModelLen: { type: 'integer', minimum: 256, maximum: 1048576 },
              dtype: { type: 'string', enum: ['auto', 'float16', 'bfloat16'] },
              quantization: { type: 'string' },
              shmSizeGiB: { type: 'integer', minimum: 1, maximum: 16 },
              numCtx: { type: 'integer', minimum: 256, maximum: 1048576 },
              keepAlive: { type: 'string' },
              numParallel: { type: 'integer', minimum: 1, maximum: 32 }
            }
          },
          startupTimeoutSec: { type: 'integer', minimum: 60, maximum: 720 },
          rollbackVersion: { type: 'integer', minimum: 1 }
        }
      },
      handler: guarded('ops_llm_plan', async (input) => {
        const { revision, signal } = current(input)
        return planLlmDeploy(input, revision, signal)
      })
    },
    {
      name: 'ops_llm_apply',
      write: true,
      description:
        '单次消费 ops_llm_plan 计划，经弹窗审批后拉取镜像/模型、启动受管推理容器并执行 /v1/models 与测试推理验证。结果未知转人工接管，严禁重放。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId', 'planId', 'planHash'],
        properties: {
          connectionId: CONNECTION_ID,
          planId: { type: 'string' },
          planHash: { type: 'string' }
        }
      },
      handler: guardedWrite('ops_llm_apply', async (input, mark) => {
        assertOnlyKeys(input, ['connectionId', 'planId', 'planHash'], '大模型执行参数')
        const { connectionId, revision, signal, check } = writeGuard('ops_llm_apply', input)
        return applyLlmDeploy({
          connectionId,
          revision,
          planId: requiredString(input, 'planId'),
          planHash: requiredString(input, 'planHash'),
          signal,
          check,
          approve: makeApprover(connectionId, mark)
        })
      })
    },
    {
      name: 'ops_llm_status',
      description: '只读查询同目标受管大模型部署历史记录与状态，不代替实时健康检查。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId'],
        properties: {
          connectionId: CONNECTION_ID,
          deployId: { type: 'string' },
          serviceName: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 20 }
        }
      },
      handler: guarded('ops_llm_status', async (input) => {
        const { revision } = current(input)
        return getLlmStatus(input, revision)
      })
    },
    {
      name: 'ops_llm_verify',
      description: '只读实时复验指定受管大模型部署的容器状态、/v1/models 模型匹配与一次测试推理，不修改历史结论。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId', 'deployId'],
        properties: {
          connectionId: CONNECTION_ID,
          deployId: { type: 'string' }
        }
      },
      handler: guarded('ops_llm_verify', async (input) => {
        assertOnlyKeys(input, ['connectionId', 'deployId'], '复验参数')
        const { connectionId, revision, signal } = current(input)
        return verifyLlmDeploy(connectionId, requiredString(input, 'deployId'), revision, signal)
      })
    },
    {
      name: 'ops_llm_logs',
      description: '只读获取受管大模型容器的日志行数、错误/OOM 命中计数与脱敏短尾，禁止返回未脱敏原文。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId', 'deployId'],
        properties: {
          connectionId: CONNECTION_ID,
          deployId: { type: 'string' },
          tail: { type: 'integer', minimum: 20, maximum: 500 }
        }
      },
      handler: guarded('ops_llm_logs', async (input) => {
        assertOnlyKeys(input, ['connectionId', 'deployId', 'tail'], '日志参数')
        const { connectionId, revision, signal } = current(input)
        const tail = assertPositiveInt(input.tail, 'tail', 20, 500) ?? 100
        return getLlmLogs(connectionId, requiredString(input, 'deployId'), revision, signal, tail)
      })
    },
    {
      name: 'ops_llm_stop',
      write: true,
      description: '高风险单独审批后停止指定受管大模型推理容器、验证端口释放并同步回收托管隧道，保留模型缓存。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId', 'deployId'],
        properties: {
          connectionId: CONNECTION_ID,
          deployId: { type: 'string' }
        }
      },
      handler: guardedWrite('ops_llm_stop', async (input, mark) => {
        assertOnlyKeys(input, ['connectionId', 'deployId'], '停止参数')
        const { connectionId, revision, signal, check } = writeGuard('ops_llm_stop', input)
        const deployId = requiredString(input, 'deployId')
        // P2：ops_llm_stop 写路径精确 noop 短路（受管部署已处于 stopped 状态）
        const existing = await getLlmDeployRecord(deployId).catch(() => null)
        if (existing && existing.connectionId === connectionId && existing.deployStatus === 'stopped') {
          const hash = computeChangePlanHash({
            tool: 'ops_llm_stop',
            connectionId,
            fullTargetRevision: revision,
            normalizedParams: redactParamsForHash(input),
            observedBaselineDigest: sha256Hex([deployId, 'stopped']),
            expectedStateDigest: sha256Hex([deployId, 'stopped']),
            domainPlanHash: null
          })
          return {
            status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true,
            tool: 'ops_llm_stop', connectionId, target: existing.serviceName, deployId,
            evidenceRef: `llm:${deployId}`, planHash: hash, previewHash: hash,
            message: `大模型服务「${existing.serviceName}」已处于 stopped 状态，本次未重复停止。`,
            idempotency: { checked: true, alreadySatisfied: true, confidence: 'exact', reason: '受管大模型服务已处于 stopped 状态', evidenceRef: `llm:${deployId}` }
          }
        }
        return stopLlmDeploy(deployId, {
          connectionId,
          revision,
          signal,
          check,
          approve: makeApprover(connectionId, mark)
        })
      })
    },
    {
      name: 'ops_llm_rollback',
      write: true,
      description: '高风险单独审批后将最新失败的大模型部署恢复至同目标已核验历史版本并重新验活，不改判原失败记录。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId', 'deployId', 'rollbackVersion'],
        properties: {
          connectionId: CONNECTION_ID,
          deployId: { type: 'string' },
          rollbackVersion: { type: 'integer', minimum: 1 }
        }
      },
      handler: guardedWrite('ops_llm_rollback', async (input, mark) => {
        assertOnlyKeys(input, ['connectionId', 'deployId', 'rollbackVersion'], '回滚参数')
        const { connectionId, revision, signal, check } = writeGuard('ops_llm_rollback', input)
        const rollbackVersion = assertPositiveInt(input.rollbackVersion, 'rollbackVersion', 1, 99_999)
        if (rollbackVersion === undefined) throw new Error('缺少有效 rollbackVersion')
        return rollbackLlmDeploy(requiredString(input, 'deployId'), rollbackVersion, {
          connectionId,
          revision,
          signal,
          check,
          approve: makeApprover(connectionId, mark)
        })
      })
    },
    {
      name: 'ops_llm_uninstall',
      write: true,
      description:
        '高风险单独审批后卸载受管大模型容器并回收托管隧道。默认 purgeWeights=false 保留缓存；为 true 时仅清理本服务隔离缓存子目录，严禁删 offlineModelDir。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId', 'deployId'],
        properties: {
          connectionId: CONNECTION_ID,
          deployId: { type: 'string' },
          purgeWeights: { type: 'boolean', description: '默认 false；仅清理归属本服务的隔离缓存子目录，严禁删除离线目录' }
        }
      },
      handler: guardedWrite('ops_llm_uninstall', async (input, mark) => {
        assertOnlyKeys(input, ['connectionId', 'deployId', 'purgeWeights'], '卸载参数')
        if (input.purgeWeights !== undefined && typeof input.purgeWeights !== 'boolean') {
          throw new Error('purgeWeights 必须是布尔值')
        }
        const { connectionId, revision, signal, check } = writeGuard('ops_llm_uninstall', input)
        const deployId = requiredString(input, 'deployId')
        // P2：ops_llm_uninstall 写路径精确 noop 短路（受管部署已处于 uninstalled 状态）
        const existing = await getLlmDeployRecord(deployId).catch(() => null)
        if (existing && existing.connectionId === connectionId && existing.deployStatus === 'uninstalled') {
          const hash = computeChangePlanHash({
            tool: 'ops_llm_uninstall',
            connectionId,
            fullTargetRevision: revision,
            normalizedParams: redactParamsForHash(input),
            observedBaselineDigest: sha256Hex([deployId, 'uninstalled']),
            expectedStateDigest: sha256Hex([deployId, 'uninstalled', input.purgeWeights === true]),
            domainPlanHash: null
          })
          return {
            status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true,
            tool: 'ops_llm_uninstall', connectionId, target: existing.serviceName, deployId,
            evidenceRef: `llm:${deployId}`, planHash: hash, previewHash: hash,
            message: `大模型服务「${existing.serviceName}」已处于 uninstalled 状态，本次未重复卸载。`,
            idempotency: { checked: true, alreadySatisfied: true, confidence: 'exact', reason: '受管大模型服务已处于 uninstalled 状态', evidenceRef: `llm:${deployId}` }
          }
        }
        return uninstallLlmDeploy(deployId, input.purgeWeights === true, {
          connectionId,
          revision,
          signal,
          check,
          approve: makeApprover(connectionId, mark)
        })
      })
    },
    {
      name: 'ops_llm_register_provider',
      write: true,
      description:
        '高风险单独审批后将已通过健康验收的大模型部署经托管隧道接入 059 多模型配置（仅支持 tunnel，重启后需重连）。密钥加密存本机；activate=true 需 moduleAdmin 并在本轮结束后延迟重载。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId', 'deployId', 'providerId'],
        properties: {
          connectionId: CONNECTION_ID,
          deployId: { type: 'string' },
          providerId: { type: 'string', description: '小写字母/数字/连字符，1–32，不得为保留名或覆盖非受管提供商' },
          label: { type: 'string' },
          endpointMode: { type: 'string', enum: ['tunnel'], description: '一期仅支持托管隧道 tunnel，禁止 direct' },
          localTunnelPort: { type: 'integer', minimum: 1024, maximum: 65535 },
          contextWindow: { type: 'integer', minimum: 256, maximum: 10000000 },
          maxTokens: { type: 'integer', minimum: 64, maximum: 10000000 },
          input: { type: 'array', items: { type: 'string', enum: ['text', 'image'] }, minItems: 1 },
          activate: { type: 'boolean', description: '默认 false；为 true 需 moduleAdmin 权限，本轮结束后延迟重载生效' }
        }
      },
      handler: guardedWrite('ops_llm_register_provider', async (input, mark) => {
        const { connectionId, revision, signal, check } = writeGuard('ops_llm_register_provider', input)
        return registerLlmProvider(input, {
          connectionId,
          revision,
          signal,
          check,
          moduleAdmin: options.moduleAdmin?.() === true,
          approve: makeApprover(connectionId, mark)
        })
      })
    }
  ]
}
