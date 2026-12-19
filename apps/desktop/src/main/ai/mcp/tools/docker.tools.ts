import type { McpToolDefinition } from '../server'
import { randomUUID } from 'node:crypto'
import type { DeployPreview, DockerContainerAction, ServiceAction } from '../../../../shared/api'
import { executeDockerAction, getDockerLogs, getDockerOverview, prepareDockerAction } from '../../../services/docker.service'
import { executeServiceAction, getServiceLogs, getServiceStatus, prepareServiceAction } from '../../../services/service.service'
import { executeDeploy, getDeployDetail, prepareDeploy, waitForDeploy } from '../../../services/deploy.service'
import { isWriteToolDenied } from '../../governance.model'
import { assertInScope } from '../../scope'
import type { OpsToolContext } from './context'
import { DOCKER_ACTION_LABEL, dockerActionApprovalDetail, serviceActionApprovalDetail, summarizeServiceStatus, summarizeServiceLogs, deployApprovalDetail, summarizeDockerOverview, summarizeDockerLogs, summarizeDeployDetail, normalizeDeployEnv, normalizeDeployHealth, CONNECTION_ID, requiredString, optionalNumber } from './helpers'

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

        const approved = await options.requestApproval({
          title: `${DOCKER_ACTION_LABEL[action]}容器「${preview.containerName}」`,
          kind: 'execute',
          connectionId: preview.connectionId,
          detail: dockerActionApprovalDetail(preview)
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝容器操作，已取消')

        const result = await executeDockerAction({
          previewId: preview.previewId,
          approvalId: randomUUID()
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
        const status = await getServiceStatus({ connectionId, unit, backend, pattern, port })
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
        const result = await getServiceLogs({ connectionId, unit, lines, file })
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

        const preview = await prepareServiceAction(
          { connectionId, unit, action },
          { origin: 'agent' }
        )
        assertInScope(options.scope(), preview.connectionId)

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
          detail: serviceActionApprovalDetail(preview)
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝服务操作，已取消')

        const result = await executeServiceAction({
          previewId: preview.previewId,
          approvalId: randomUUID()
        })
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        return {
          connectionId,
          unit: preview.unit,
          action,
          ok: result.ok,
          message: result.message,
          state: result.status?.state
        }
      })
    },
    {
      name: 'ops_docker_deploy',
      description:
        '通过 Compose 在指定 SSH 主机受控部署（写/执行类，必须用户审批）。部署前会执行 compose config 校验并生成一次性预览；审批弹层展示目标、项目、环境变量键名、健康检查、镜像、端口、风险提示与 Compose 全文。执行时上传 Compose 与临时 .env，运行 compose up -d --no-build --remove-orphans，按观察窗口做健康检查，结束后删除 .env。健康检查失败不会标记成功。',
      write: true,
      inputSchema: {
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
          timeoutMs: {
            type: 'number',
            description: '部署超时，默认 300000，30s-15min'
          }
        },
        required: ['connectionId', 'project', 'composeContent', 'health'],
        additionalProperties: false
      },
      handler: async (input) => {
        const started = Date.now()
        const connectionId = requiredString(input, 'connectionId')
        // scope 必须在任何远程操作之前校验
        assertInScope(options.scope(), connectionId)

        const project = requiredString(input, 'project')
        const composeContent = requiredString(input, 'composeContent')
        const env = normalizeDeployEnv(input.env)
        const health = normalizeDeployHealth(input.health)
        const timeoutMs = optionalNumber(input, 'timeoutMs') ?? 300_000

        // 审计只记元数据与键名，不写 Compose 全文与环境变量值
        const auditArgs = (preview?: DeployPreview): string =>
          JSON.stringify({
            connectionId,
            project,
            version: preview?.version ?? null,
            contentHash: preview?.contentHash.slice(0, 12) ?? null,
            envKeys: preview?.envKeys ?? env.map((item) => item.key),
            healthType: preview?.health.type ?? health.type,
            timeoutMs
          })
        const auditFailure = (message: string, approval?: 'denied'): void => {
          void options.audit({
            at: new Date().toISOString(),
            source: 'agent',
            tool: 'ops_docker_deploy',
            connectionId,
            status: 'error',
            durationMs: Date.now() - started,
            args: auditArgs(),
            error: message,
            ...(approval ? { approval, confirmedBy: 'local-user' } : {})
          })
        }

        const policy = options.getPolicy?.()
        if (policy && isWriteToolDenied(policy, 'ops_docker_deploy')) {
          const message = '写工具 ops_docker_deploy 已被本地治理策略禁用'
          auditFailure(message)
          throw new Error(message)
        }

        let preview: DeployPreview
        try {
          preview = await prepareDeploy(
            { connectionId, project, composeContent, env, health, timeoutMs },
            { origin: 'agent' }
          )
          assertInScope(options.scope(), preview.connectionId)
        } catch (cause) {
          auditFailure(cause instanceof Error ? cause.message : String(cause))
          throw cause
        }

        const approved = await options.requestApproval({
          title: `部署 Compose 项目「${preview.project}」v${preview.version}`,
          kind: 'execute',
          connectionId: preview.connectionId,
          detail: deployApprovalDetail(preview)
        })
        if (!approved) {
          const message = '用户拒绝执行部署，已取消'
          void options.audit({
            at: new Date().toISOString(),
            source: 'agent',
            tool: 'ops_docker_deploy',
            connectionId,
            status: 'error',
            durationMs: Date.now() - started,
            args: auditArgs(preview),
            error: message,
            approval: 'denied',
            confirmedBy: 'local-user'
          })
          throw new Error(message)
        }

        let deployId: string
        try {
          const result = await executeDeploy({
            previewId: preview.previewId,
            approvalId: randomUUID(),
            confirmedName: preview.connectionName
          })
          deployId = result.deployId
        } catch (cause) {
          auditFailure(cause instanceof Error ? cause.message : String(cause))
          throw cause
        }

        await waitForDeploy(deployId)
        const detail = await getDeployDetail(deployId)
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        return summarizeDeployDetail(detail)
      }
    },
  ]
}
