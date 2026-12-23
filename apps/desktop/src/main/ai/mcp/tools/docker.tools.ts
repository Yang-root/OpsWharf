import type { McpToolDefinition } from '../server'
import { sshGuard } from './ssh-guard'
import { withDeploymentLock } from '../../../services/deployment-lock'
import { randomUUID } from 'node:crypto'
import type { DockerContainerAction, ServiceAction } from '../../../../shared/api'
import { executeDockerAction, getDockerLogs, getDockerOverview, prepareDockerAction } from '../../../services/docker.service'
import { executeServiceAction, getServiceLogs, getServiceStatus, prepareServiceAction } from '../../../services/service.service'
import { createDeploymentTools } from './deployment.tools'
import { assertInScope } from '../../scope'
import type { OpsToolContext } from './context'
import { DOCKER_ACTION_LABEL, dockerActionApprovalDetail, serviceActionApprovalDetail, summarizeServiceStatus, summarizeServiceLogs, summarizeDockerOverview, summarizeDockerLogs, CONNECTION_ID, requiredString, optionalNumber } from './helpers'

export function createDockerTools(context: OpsToolContext): McpToolDefinition[] {
  const { options, guarded, guardedWrite } = context
  return [
    {
      name: 'ops_docker_ps',
      description:
        '查看指定 SSH 主机上的 Docker 版本、容器列表与 Compose 项目（只读）。只执行固定的 docker version / ps / compose ls 命令，不接受任意 Docker 参数。返回容器 ID 短值、名称、镜像、状态、健康、项目与端口摘要。',
      inputSchema: {
        type: 'object',
        properties: { connectionId: CONNECTION_ID },
        required: ['connectionId'],
        additionalProperties: false
      },
      handler: guarded('ops_docker_ps', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const overview = await getDockerOverview({ connectionId })
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        return summarizeDockerOverview(overview)
      })
    },
    {
      name: 'ops_docker_logs',
      description:
        '读取指定容器的日志尾部（只读）。只执行固定 docker logs 命令，默认 500 行、最多 2000 行；返回尾部 4000 字符，完整输出显示在工作区。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          containerId: { type: 'string', description: '容器 ID 或唯一前缀' },
          tail: {
            type: 'integer',
            minimum: 1,
            maximum: 2000,
            description: '读取行数，默认 500'
          }
        },
        required: ['connectionId', 'containerId'],
        additionalProperties: false
      },
      handler: guarded('ops_docker_logs', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const containerId = requiredString(input, 'containerId')
        const tail = optionalNumber(input, 'tail') ?? 500
        if (!Number.isInteger(tail) || tail < 1 || tail > 2_000) {
          throw new Error('参数 tail 需在 1-2000 之间')
        }
        const result = await getDockerLogs({ connectionId, containerId, tail })
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        return summarizeDockerLogs(result, containerId, tail)
      })
    },
    {
      name: 'ops_docker_action',
      description:
        '启动、停止或重启指定容器（写/执行类，必须用户审批）。只允许 start / stop / restart，不接受 rm、rmi、prune、exec 等破坏性操作。审批弹层展示目标环境、容器、动作与预览有效期；执行前会复核容器状态，对象变化则拒绝。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          containerId: { type: 'string', description: '容器 ID 或唯一前缀' },
          action: {
            type: 'string',
            enum: ['start', 'stop', 'restart'],
            description: '容器动作'
          }
        },
        required: ['connectionId', 'containerId', 'action'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_docker_action', async (input, markApproval) => {
        const connectionId = requiredString(input, 'connectionId')
        const containerId = requiredString(input, 'containerId')
        const rawAction = requiredString(input, 'action')
        if (rawAction !== 'start' && rawAction !== 'stop' && rawAction !== 'restart') {
          throw new Error('action 只允许 start / stop / restart')
        }
        const action: DockerContainerAction = rawAction

        const preview = await prepareDockerAction(
          { connectionId, containerId, action },
          { origin: 'agent' }
        )
        assertInScope(options.scope(), preview.connectionId)

        const approvalId = randomUUID()
        const approved = await options.requestApproval({
          deploymentApprovalId: approvalId, deploymentEnv: preview.env,
          title: `${DOCKER_ACTION_LABEL[action]}容器「${preview.containerName}」`,
          kind: 'execute',
          connectionId: preview.connectionId,
          detail: dockerActionApprovalDetail(preview)
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝容器操作，已取消')

        const result = await executeDockerAction({
          previewId: preview.previewId,
          approvalId
        })
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        return {
          connectionId,
          containerId: preview.containerId,
          containerName: preview.containerName,
          action,
          ok: result.ok,
          message: result.message
        }
      })
    },
    {
      name: 'ops_service_status',
      description:
        '查询指定 SSH 主机上的服务运行状态（只读）。systemd 后端读取固定 systemctl show/status、ps、ss 输出；进程后端按进程匹配串或端口查询。返回状态、主 PID、监听端口、进程与详情摘要。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          unit: { type: 'string', description: '服务单元名，如 sshd.service；进程后端用于显示' },
          backend: { type: 'string', enum: ['systemd', 'process'], description: '默认 systemd' },
          pattern: { type: 'string', description: '进程后端匹配串' },
          port: { type: 'integer', minimum: 1, maximum: 65535, description: '进程后端监听端口' }
        },
        required: ['connectionId', 'unit'],
        additionalProperties: false
      },
      handler: guarded('ops_service_status', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const unit = requiredString(input, 'unit')
        const backend = input.backend === 'process' ? 'process' : 'systemd'
        const pattern = typeof input.pattern === 'string' ? input.pattern : undefined
        const port = typeof input.port === 'number' ? input.port : undefined
        const status = await getServiceStatus({ connectionId, unit, backend, pattern, port }, options.scopeRevision?.(connectionId))
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        return summarizeServiceStatus(status)
      })
    },
    {
      name: 'ops_service_logs',
      description:
        '读取指定服务的日志尾部（只读）。默认读取 journal 最近 200 行，最多 2000 行；file 仅允许 /var/log/ 下的绝对路径。返回尾部 4000 字符，完整输出显示在工作区。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          unit: { type: 'string', description: '服务单元名' },
          lines: { type: 'integer', minimum: 1, maximum: 2000, description: '读取行数，默认 200' },
          file: { type: 'string', description: '可选：/var/log/ 下的日志文件' }
        },
        required: ['connectionId', 'unit'],
        additionalProperties: false
      },
      handler: guarded('ops_service_logs', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const unit = requiredString(input, 'unit')
        const lines = optionalNumber(input, 'lines') ?? 200
        const file = typeof input.file === 'string' ? input.file : undefined
        const result = await getServiceLogs({ connectionId, unit, lines, file }, options.scopeRevision?.(connectionId))
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        return summarizeServiceLogs(result, unit, lines)
      })
    },
    {
      name: 'ops_service_action',
      description:
        '启动、停止、重启或重载指定 systemd 服务（写/执行类，必须用户审批）。只允许 start / stop / restart / reload；审批弹层展示目标、单元、动作、当前状态与预览有效期；执行前复核连接与服务状态，变化则拒绝。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          unit: { type: 'string', description: 'systemd 服务单元名' },
          action: {
            type: 'string',
            enum: ['start', 'stop', 'restart', 'reload'],
            description: '服务动作'
          }
        },
        required: ['connectionId', 'unit', 'action'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_service_action', async (input, markApproval) => {
        const connectionId = requiredString(input, 'connectionId')
        const unit = requiredString(input, 'unit')
        const rawAction = requiredString(input, 'action')
        if (
          rawAction !== 'start' &&
          rawAction !== 'stop' &&
          rawAction !== 'restart' &&
          rawAction !== 'reload'
        ) {
          throw new Error('action 只允许 start / stop / restart / reload')
        }
        const action: ServiceAction = rawAction

        const guard = sshGuard(options, connectionId, 'ops_service_action')
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_@-]*(?:\.service)?$/.test(unit) ||
            /^(?:ssh|sshd|network|networking|NetworkManager|systemd[^.]*|dbus|firewalld|ufw|nftables|iptables)(?:@|\.|$)/i.test(unit))
          throw Error('拒绝操作关键服务或非普通服务单元，请人工核对')
        const approvalId = randomUUID()
        const preview = await prepareServiceAction(
          { connectionId, unit, action },
          { origin: 'agent', revision: guard.revision }
        )
        assertInScope(options.scope(), preview.connectionId)

        guard.check()
        if (action === 'start' && preview.currentState === 'active' ||
            action === 'stop' && preview.currentState === 'inactive') {
          return {connectionId,unit:preview.unit,action,state:preview.currentState,verified:true,ok:true,
            status:'unchanged',evidenceRef:'service:'+preview.previewId,message:'服务已处于目标状态，本次未执行变更。'}
        }
        const labels: Record<ServiceAction, string> = {
          start: '启动',
          stop: '停止',
          restart: '重启',
          reload: '重载'
        }
        const approved = await options.requestApproval({
          title: `${labels[action]}服务「${preview.unit}」`,
          kind: 'execute',
          connectionId: preview.connectionId,
          ...(action === 'stop' && { highRisk: true as const }),
          deploymentApprovalId: approvalId, deploymentEnv: preview.env,
          detail: serviceActionApprovalDetail(preview) + '\n可能造成服务中断，请核对维护窗口。操作后复验服务状态。'
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝服务操作，已取消')

        const result = await withDeploymentLock(connectionId, async () => {
          guard.check()
          return executeServiceAction({
            previewId: preview.previewId, approvalId, confirmedName: preview.connectionName
          }, { expectedRevision: guard.revision, beforeSubmit: guard.check })
        })
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        const verified = !guard.signal?.aborted && result.ok && result.status?.state === (action === 'stop' ? 'inactive' : 'active')
        return {
          connectionId, unit: preview.unit, action, approvalId, ok: verified, verified,
          evidenceRef: 'service:' + preview.previewId, status: verified ? 'succeeded' : 'manual_takeover',
          message: verified ? result.message : '操作未确认，请在 SSH 工作区复核', state: result.status?.state
        }
      })
    },
    ...createDeploymentTools(context)
  ]
}
