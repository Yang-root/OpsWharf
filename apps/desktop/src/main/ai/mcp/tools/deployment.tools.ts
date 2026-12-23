import type { DeploymentPlan } from '../../../../shared/api'
import type { McpToolDefinition } from '../server'
import type { OpsToolContext } from './context'
import { assertInScope } from '../../scope'
import { isWriteToolDenied } from '../../governance.model'
import { applyDeployment, deploymentLogs, deploymentStatus, planCompose, planDockerInit, verifyDeployment } from '../../../services/deployment-plan.service'
import { CONNECTION_ID, normalizeDeployEnv, normalizeDeployHealth, optionalNumber, requiredString } from './helpers'

const compose = {
  type: 'object',
  properties: {
    connectionId: CONNECTION_ID,
    project: {
      type: 'string',
      description: 'Compose 项目名，小写字母/数字/-/_，最长 63'
    },
    composeContent: {
      type: 'string',
      description: 'docker-compose.yml 全文，最多 256 KB'
    },
    env: {
      type: 'array',
      description: '环境变量键值；只用于本次部署，值不落盘',
      items: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          value: { type: 'string' }
        },
        required: ['key', 'value'],
        additionalProperties: false
      }
    },
    health: {
      type: 'object',
      description: '健康检查配置',
      properties: {
        type: { type: 'string', enum: ['compose', 'http'] },
        url: { type: 'string', description: 'HTTP 健康检查 URL，type=http 时必填' },
        windowMs: { type: 'number', description: '观察窗口，默认 60000，10s-10min' },
        intervalMs: { type: 'number', description: '轮询间隔，默认 3000，1-30s' }
      },
      required: ['type'],
      additionalProperties: false
    },
    rollbackVersion: { type: 'integer', minimum: 1, description: '仅限明确授权在健康检查失败后恢复的历史版本' },
    timeoutMs: {
      type: 'number',
      description: '部署超时，默认 300000，30s-15min'
    }
  },
  required: ['connectionId', 'project', 'composeContent', 'health'],
  additionalProperties: false
}
const applySchema = {
  type: 'object', additionalProperties: false, required: ['connectionId', 'planId', 'planHash'],
  properties: { connectionId: CONNECTION_ID, planId: { type: 'string' }, planHash: { type: 'string' } }
}
const rollbackSchema = {
  type: 'object', additionalProperties: false, required: ['connectionId', 'deployId', 'rollbackVersion', 'health'],
  properties: {
    connectionId: CONNECTION_ID, deployId: { type: 'string' },
    rollbackVersion: { type: 'integer', minimum: 1 }, health: compose.properties.health,
    env: compose.properties.env, timeoutMs: compose.properties.timeoutMs
  }
}

type Args = Record<string, unknown>
function only(input: Args, fields: string[]) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(k => !fields.includes(k))) {
    throw Error('部署参数包含未支持字段')
  }
}

export function createDeploymentTools({ options, guarded, guardedWrite }: OpsToolContext): McpToolDefinition[] {
  function current(args: Args) {
    const connectionId = requiredString(args, 'connectionId')
    assertInScope(options.scope(), connectionId)
    const revision = options.scopeRevision?.(connectionId)
    const signal = options.taskSignal?.()
    if (!revision || !signal || signal.aborted) throw Error('授权目标或任务已失效，请重新选择范围')
    return { connectionId, revision, signal }
  }

  function composePlan(input: Args, rollback = false) {
    only(input, Object.keys(rollback ? rollbackSchema.properties : compose.properties))
    const { connectionId, revision } = current(input)
    return planCompose({
      connectionId, project: rollback ? '' : requiredString(input, 'project'),
      composeContent: rollback ? '' : requiredString(input, 'composeContent'), env: normalizeDeployEnv(input.env),
      health: normalizeDeployHealth(input.health), timeoutMs: optionalNumber(input, 'timeoutMs') ?? 300_000
    }, revision, input.rollbackVersion, rollback ? requiredString(input, 'deployId') : undefined)
  }

  function apply(name: string, kind: DeploymentPlan['kind'], direct = false) {
    return guardedWrite(name, async (input, mark) => {
      const { connectionId, revision, signal } = current(input)
      const check = (includesRecovery=false) => {
        const active = current(input)
        if (active.signal !== signal || active.revision !== revision || options.taskWriteBlock?.()) {
          throw Error('任务或权限已变化，请重新规划')
        }
        const policy = options.getPolicy?.()
        const names = kind === 'compose' ? ['ops_deploy_execute', 'ops_docker_deploy'] : [name]
        if(includesRecovery) names.push('ops_deploy_rollback')
        if (policy && names.some(n => isWriteToolDenied(policy, n))) throw Error('本地策略已禁用该变更')
      }
      check()
      if (!direct) only(input, applySchema.required)
      const ids = direct ? await composePlan(input, name === 'ops_deploy_rollback') : {
        planId: requiredString(input, 'planId'), planHash: requiredString(input, 'planHash')
      }
      const result = await applyDeployment({
        connectionId, revision, signal, kind, planId: ids.planId, planHash: ids.planHash, check,
        approve: async (plan, detail, deploymentApprovalId) => {
          const allowed = await options.requestApproval({
            title: name === 'ops_deploy_rollback' ? '回滚 Compose 项目「' + plan.project + '」至 v' + input.rollbackVersion :
              kind === 'compose' ? '部署 Compose 项目「' + plan.project + '」v' + plan.version : '初始化 Docker 环境',
            connectionId, kind: 'execute', detail, deploymentApprovalId, deploymentEnv: plan.env
          })
          mark(allowed ? 'allowed' : 'denied')
          return allowed
        }
      })
      return result
    })
  }

  return [
    {
      name: 'ops_docker_deploy', write: true,
      description: '生成并审批 SSH Compose 部署计划，审批后校验、部署并验活。仅在用户指定 rollbackVersion 时允许健康检查失败后恢复该版本。',
      inputSchema: compose, handler: apply('ops_docker_deploy', 'compose', true)
    },
    {
      name: 'ops_env_init_plan',
      description: '生成 SSH Docker CE 环境初始化只读计划。需已授权 root 主机、Python 3、systemd 和已配置的软件源。可同时指定日志大小和文件数。',
      inputSchema: { type: 'object', additionalProperties: false, required: ['connectionId'],
        properties: { connectionId: CONNECTION_ID, logMaxSizeMB: { type: 'integer', minimum: 1, maximum: 1024 },
          logMaxFiles: { type: 'integer', minimum: 1, maximum: 100 },
          registryMirror: { type: 'string', description: '仅可添加用户明确指定的可信 HTTPS 镜像加速站点，不带路径和凭据' } } },
      handler: guarded('ops_env_init_plan', async input => {
        const { connectionId, revision, signal } = current(input)
        return planDockerInit(connectionId, revision, signal, input.logMaxSizeMB, input.logMaxFiles, input.registryMirror)
      }, args => only(args, ['connectionId', 'logMaxSizeMB', 'logMaxFiles', 'registryMirror']))
    },
    {
      name: 'ops_env_init_apply', write: true,
      description: '单次审批并执行 Docker 初始化计划，返回验证、配置恢复或需人工接管的状态。',
      inputSchema: applySchema, handler: apply('ops_env_init_apply', 'docker-init')
    },
    {
      name: 'ops_deploy_plan', description: '只读生成 SSH Compose 部署计划，返回五分钟有效的计划编号和哈希。审批后才上传校验。',
      inputSchema: compose, handler: guarded('ops_deploy_plan', composePlan)
    },
    {
      name: 'ops_deploy_execute', write: true, description: '申请人工审批并执行指定的 Compose 部署计划，严禁重放。',
      inputSchema: applySchema, handler: apply('ops_deploy_execute', 'compose')
    },
    {
      name: 'ops_deploy_rollback', write: true, description: '明确要求手动回滚最新失败部署时，按原版本的环境变量、健康参数和超时核对归档，单独审批并恢复配置。',
      inputSchema: rollbackSchema, handler: apply('ops_deploy_rollback', 'compose', true)
    },
    ...([
      ['ops_deploy_status', '按完整部署编号读取授权主机的部署、核验与恢复状态，不重新执行。', deploymentStatus],
      ['ops_deploy_logs', '返回部署日志留存行数、错误匹配行数与本地记录引用，不返回原文。', deploymentLogs],
      ['ops_deploy_verify', '只读复验最新 Agent 部署对应项目的当前容器状态，不改历史结论。', verifyDeployment]
    ] as const).map(([name, description, read]) => ({
      name, description,
      inputSchema: { type: 'object', additionalProperties: false, required: ['connectionId','deployId'],
        properties: { connectionId: CONNECTION_ID, deployId: { type: 'string' } } },
      handler: guarded(name, async input => {
        const { connectionId, revision, signal } = current(input)
        return read(connectionId, requiredString(input, 'deployId'), revision, signal)
      }, args => only(args, ['connectionId','deployId']))
    }))
  ]
}
