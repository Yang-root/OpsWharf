import { isWriteToolDenied } from '../../governance.model'
import { assertServiceUnit } from '../../../services/service.model'
import { learnedRunbook, learnedRunbooks } from '../../../services/learning.service'
import type { McpToolDefinition } from '../server'
import { readConnections } from '../../../models/connection.repository'
import { getRunbook, listRunbooks, runRunbook } from '../../../services/runbook.service'
import { normalizeWorkflow } from '../../../services/workflow.engine'
import { workflows } from '../../../services/workflow.service'
import { assertInScope, isInScope } from '../../scope'
import type { OpsToolContext } from './context'
import { summarizeRunbook, runbookApprovalDetail, CONNECTION_ID, requiredString, optionalString, optionalNumber } from './helpers'

export function createWorkflowTools(context: OpsToolContext): McpToolDefinition[] {
  const { options, guarded, guardedWrite } = context
  return [
    {
      name: 'ops_workflow_start',
      description: '启动只读检查或发布核验。release 需要项目名，等待用户在工作台关联部署，不会执行发布。用 ops_workflow_list 跟踪状态。',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['mode', 'sshId'],
        properties: {
          mode: { type: 'string', enum: ['check', 'release'] }, sshId: CONNECTION_ID,
          dbId: CONNECTION_ID, project: { type: 'string', description: 'Compose 项目名' }
        }
      },
      handler: guarded('ops_workflow_start', async input => {
        const mode = requiredString(input, 'mode')
        if (mode !== 'check' && mode !== 'release') throw new Error('流程类型无效')
        const plan = normalizeWorkflow({ mode, sshId: requiredString(input, 'sshId'),
          dbId: optionalString(input, 'dbId'), project: optionalString(input, 'project') })
        const scope = options.scope()
        assertInScope(scope, plan.sshId)
        if (plan.dbId) assertInScope(scope, plan.dbId)
        const run = await workflows.start(plan, 'agent')
        return { id: run.id, status: run.status, steps: run.steps.map(s => s.kind) }
      })
    },
    {
      name: 'ops_workflow_list',
      description: '查询当前授权范围的最近 20 个编排任务。传入 id 可单独查看某次任务。',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false },
      handler: guarded('ops_workflow_list', async input => {
        const id = optionalString(input, 'id')
        const runs = await workflows.list()
        const scope = options.scope()
        return { runs: runs.filter(r => (!id || r.id === id) && isInScope(scope, r.sshId) &&
          (!r.dbId || isInScope(scope, r.dbId)) && r.targets.every(t => isInScope(scope, t.id)))
          .slice(0, 20).map(r => ({ id: r.id, mode: r.mode, status: r.status, updatedAt: r.updatedAt,
            steps: r.steps.map(({ kind, status, summary }) => ({ kind, status, summary })) })) }
      })
    },
    {
      name: 'ops_runbook_list',
      description:
        '列出版本化处理手册（只读）。返回内置与自定义手册的名称、版本、参数与步骤工具；不执行任何步骤。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler: guarded('ops_runbook_list', async () => ({
        runbooks: [...await listRunbooks(),...await learnedRunbooks(options.scope()).catch(()=>[])].map(summarizeRunbook)
      }))
    },
    {
      name: 'ops_runbook_detail',
      description: '查看指定处理手册的某个版本（只读），包含参数、步骤、验证与恢复步骤。',
      inputSchema: {
        type: 'object',
        properties: {
          runbookId: { type: 'string', description: '手册 ID' },
          version: { type: 'integer', minimum: 1, description: '可选版本号，默认最新' }
        },
        required: ['runbookId'],
        additionalProperties: false
      },
      handler: guarded('ops_runbook_detail', async (input) => {
        const runbookId = requiredString(input, 'runbookId')
        const version = optionalNumber(input, 'version')
        return summarizeRunbook(runbookId.startsWith('learning:') ?
          await learnedRunbook(runbookId,options.scope(),version) : await getRunbook(runbookId, version))
      })
    },
    {
      name: 'ops_runbook_run',
      description:
        '在指定 SSH 连接上执行处理手册（写/执行类，必须用户审批）。步骤只允许注册表内工具；含 service.action 写步骤时会复核审批与状态，生产连接仍需界面确认。失败即停止后续步骤。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          runbookId: { type: 'string', description: '手册 ID' },
          connectionId: CONNECTION_ID,
          values: {
            type: 'object',
            description: '参数键值，仅允许手册声明的参数',
            additionalProperties: true
          }
        },
        required: ['runbookId', 'connectionId'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_runbook_run', async (input, markApproval) => {
        const runbookId = requiredString(input, 'runbookId')
        const connectionId = requiredString(input, 'connectionId')
        const learned=runbookId.startsWith('learning:')
        const definition = learned ? await learnedRunbook(runbookId,options.scope()) : await getRunbook(runbookId)
        assertInScope(options.scope(), connectionId)
        const connection = (await readConnections()).find((item) => item.id === connectionId)
        if (!connection) throw new Error('连接不存在')
        const values =
          input.values && typeof input.values === 'object'
            ? (input.values as Record<string, string | number | boolean>)
            : {}

        const signal=options.taskSignal?.()
        const checkLearned=()=>{
          const policy=options.getPolicy?.()
          if (!signal || signal.aborted || signal!==options.taskSignal?.() || options.taskWriteBlock?.() ||
            (policy && isWriteToolDenied(policy,'ops_runbook_run')) ||
            options.scopeRevision?.(connectionId)!==connection.updatedAt ||
            Object.keys(values).some(k=>!definition.parameters.some(p=>p.name===k))) throw Error('经验手册参数、授权或目标无效')
        }
        if (learned) checkLearned()
        const unit=learned && definition.parameters.length ? assertServiceUnit(values.unit) : undefined
        const approved = await options.requestApproval({
          title: `执行处理手册「${definition.name}」`,
          kind: 'execute',
          connectionId,
          detail: runbookApprovalDetail(definition, connection.name, connection.env, values) + (unit ? `\n服务单元 ${unit}` : '')
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝执行处理手册，已取消')
        assertInScope(options.scope(), connectionId)

        if (learned) {
          await learnedRunbook(runbookId,options.scope(),definition.version)
          checkLearned()
        }
        const summary = await runRunbook(
          { runbookId, version: definition.version, connectionId, expectedUpdatedAt: connection.updatedAt, values },
          { origin: 'agent', approvedWrite: true, ...(learned && {signal}) }
        )
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        return {
          runId: summary.id,
          runbook: summary.runbookName,
          version: summary.runbookVersion,
          connectionName: summary.connectionName,
          status: summary.status,
          steps: summary.steps
        }
      })
    },
  ]
}
