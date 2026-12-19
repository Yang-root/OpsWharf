import type { McpToolDefinition } from '../server'
import { randomUUID } from 'node:crypto'
import type { ScriptInterpreter, ScriptRunPreview } from '../../../../shared/api'
import { readConnectionMetrics, listConnectionDir, writeConnectionFile } from '../../../services/ssh.service'
import { executeScriptRun, getScriptRun, prepareScriptRun, waitForScriptRun } from '../../../services/script.service'
import { executeStorageCleanup, prepareStorageCleanup, scanStorage } from '../../../services/storage-governance.service'
import { formatStorageBytes } from '../../../services/storage-governance.model'
import { assertInScope } from '../../scope'
import type { OpsToolContext } from './context'
import { scriptApprovalDetail, normalizeScriptVerify, summarizeScriptRun, CONNECTION_ID, requiredString, optionalString, storageAdvancedInput } from './helpers'

export function createSshTools(context: OpsToolContext): McpToolDefinition[] {
  const { options, guarded, guardedWrite } = context
  return [
    {
      name: 'ops_ssh_metrics',
      description:
        '采集指定 SSH 主机的负载、CPU 核数、内存、磁盘与运行时长。只执行固定只读模板，不接受任意命令。',
      inputSchema: {
        type: 'object',
        properties: { connectionId: CONNECTION_ID },
        required: ['connectionId'],
        additionalProperties: false
      },
      handler: guarded('ops_ssh_metrics', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const metrics = await readConnectionMetrics(connectionId)
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        return metrics
      })
    },
    {
      name: 'ops_ssh_list_dir',
      description:
        '浏览指定 SSH 主机的远程目录（只读）。不传 path 时列出登录用户 home 目录，返回目录层级与文件元数据。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          path: { type: 'string', description: '可选的绝对路径，例如 /var/log' }
        },
        required: ['connectionId'],
        additionalProperties: false
      },
      handler: guarded('ops_ssh_list_dir', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const path = optionalString(input, 'path')
        const listing = await listConnectionDir(connectionId, path)
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
        return listing
      })
    },
    {
      name: 'ops_sftp_write',
      description:
        '向指定 SSH 主机 home 目录内写入文本文件（覆盖同名文件，内容最多 256 KB）。执行前会向用户请求审批并展示路径与内容预览；用户拒绝、超时或界面不可用时不会写入。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          remotePath: { type: 'string', description: 'home 内的绝对路径，例如 /home/ops/tmp/a.sh' },
          content: { type: 'string', description: '文件文本内容，最多 256 KB' }
        },
        required: ['connectionId', 'remotePath', 'content'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_sftp_write', async (input, markApproval) => {
        const connectionId = requiredString(input, 'connectionId')
        const remotePath = requiredString(input, 'remotePath')
        const content = optionalString(input, 'content') ?? ''
        if (content.length > 256 * 1024) throw new Error('文件内容最多 256 KB')

        const preview =
          content.length > 2000
            ? `${content.slice(0, 2000)}\n…（共 ${content.length} 个字符，已截断预览）`
            : content || '(空文件)'

        const approved = await options.requestApproval({
          title: `写入远程文件 ${remotePath}`,
          kind: 'edit',
          connectionId,
          detail: preview
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝写入文件，已取消')

        return writeConnectionFile(connectionId, remotePath, content)
      })
    },
    {
      name: 'ops_ssh_run_script',
      description:
        '在指定 SSH 主机执行受控脚本（写/执行类，必须用户审批）。可选择已保存脚本或提供临时脚本；审批弹层会展示目标环境、脚本全文、参数、工作目录、超时与哈希。首期仅 Linux/POSIX，解释器限 bash/sh/python3，每次执行单独审批。返回运行状态、退出码、验证结果与输出尾部；退出码 0 不代表目标达成。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          scriptId: {
            type: 'string',
            description: '已保存脚本 ID；与 content 二选一'
          },
          content: {
            type: 'string',
            description: '临时脚本内容；与 scriptId 二选一，最多 64 KB'
          },
          name: {
            type: 'string',
            description: '临时脚本名称，默认「临时脚本」'
          },
          interpreter: {
            type: 'string',
            enum: ['bash', 'sh', 'python3'],
            description: '临时脚本解释器，默认 bash'
          },
          args: {
            type: 'array',
            items: { type: 'string' },
            description: '逐个传入的参数，不做 shell 字符串拼接'
          },
          workdir: {
            type: 'string',
            description: '相对远程 home 的子目录，默认 home'
          },
          timeoutMs: {
            type: 'number',
            description: '执行超时，1000-600000 毫秒，默认 60000'
          },
          verify: {
            type: 'object',
            description: '可选验证脚本；主脚本成功后执行，结果单独返回',
            properties: {
              interpreter: { type: 'string', enum: ['bash', 'sh', 'python3'] },
              content: { type: 'string' },
              timeoutMs: { type: 'number' }
            },
            required: ['content'],
            additionalProperties: false
          }
        },
        required: ['connectionId'],
        additionalProperties: false
      },
      handler: async (input) => {
        const started = Date.now()
        const connectionId = requiredString(input, 'connectionId')
        const scriptId = optionalString(input, 'scriptId')
        const content = optionalString(input, 'content')
        if ((scriptId ? 1 : 0) + (content ? 1 : 0) !== 1) {
          throw new Error('scriptId 与 content 必须二选一')
        }

        const rawArgs = input.args
        if (
          rawArgs !== undefined &&
          (!Array.isArray(rawArgs) || rawArgs.some((arg) => typeof arg !== 'string'))
        ) {
          throw new Error('参数 args 必须是字符串数组')
        }
        const args = (rawArgs as string[] | undefined) ?? []
        if (input.timeoutMs !== undefined && typeof input.timeoutMs !== 'number') {
          throw new Error('参数 timeoutMs 必须是数字')
        }

        const definition = content
          ? {
              name: optionalString(input, 'name') ?? '临时脚本',
              connectionId,
              interpreter: (optionalString(input, 'interpreter') ?? 'bash') as ScriptInterpreter,
              content,
              args,
              workdir: optionalString(input, 'workdir') ?? '',
              timeoutMs: (input.timeoutMs as number | undefined) ?? 60_000
            }
          : undefined

        if (definition) assertInScope(options.scope(), connectionId)

        const auditArgs = JSON.stringify({
          scriptId: scriptId ?? null,
          scriptName: definition?.name ?? null,
          interpreter: definition?.interpreter ?? null,
          argc: definition?.args.length ?? null,
          workdir: definition?.workdir ?? null,
          timeoutMs: definition?.timeoutMs ?? null
        })
        const auditFailure = (message: string, approval?: 'denied'): void => {
          void options.audit({
            at: new Date().toISOString(),
            source: 'agent',
            tool: 'ops_ssh_run_script',
            connectionId,
            status: 'error',
            durationMs: Date.now() - started,
            args: auditArgs,
            error: message,
            ...(approval ? { approval, confirmedBy: 'local-user' } : {})
          })
        }

        const verify = normalizeScriptVerify(input.verify)
        let preview: ScriptRunPreview
        try {
          preview = await prepareScriptRun({
            origin: 'agent',
            ...(scriptId ? { scriptId } : { definition: definition as NonNullable<typeof definition> }),
            ...(verify ? { verify } : {})
          })
          if (scriptId && preview.connectionId !== connectionId) {
            throw new Error('该脚本不属于指定连接')
          }
          assertInScope(options.scope(), preview.connectionId)
        } catch (cause) {
          auditFailure(cause instanceof Error ? cause.message : String(cause))
          throw cause
        }

        const approved = await options.requestApproval({
          title: `执行脚本「${preview.scriptName}」`,
          kind: 'execute',
          connectionId: preview.connectionId,
          detail: scriptApprovalDetail(preview)
        })
        if (!approved) {
          const message = '用户拒绝执行脚本，已取消'
          auditFailure(message, 'denied')
          throw new Error(message)
        }

        let runId: string
        try {
          const result = await executeScriptRun({
            previewId: preview.previewId,
            approvalId: randomUUID()
          })
          runId = result.runId
        } catch (cause) {
          auditFailure(cause instanceof Error ? cause.message : String(cause))
          throw cause
        }

        await waitForScriptRun(runId)
        const run = await getScriptRun(runId)
        if (!run) {
          return { runId, status: 'unknown', note: '运行已提交，但详情暂时不可用' }
        }
        options.publishWorkspace?.({ kind: 'open', connectionId: preview.connectionId, workspace: 'ssh' })
        return summarizeScriptRun(run)
      }
    },
    {
      name: 'ops_storage_scan',
      description:
        '只读盘点指定 SSH 主机目录的日志与存储（只读）。通过固定 du / find 模板采集目录总量、文件清单、近 N 天修改量，按过期日志、历史制品、大文件三类规则列出清理候选与预计释放空间，并显式返回不可读目录、权限不足、命令失败与输出截断。活跃文件、受保护路径与软链接不会进入候选。扫描不删除任何文件；当前任务有作用域时连接必须在范围内。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          roots: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            maxItems: 5,
            description: '绝对路径扫描目录，最多 5 个'
          },
          maxDepth: {
            type: 'integer',
            minimum: 1,
            maximum: 5,
            description: 'find 最大深度，默认 3'
          },
          activeMinutes: {
            type: 'integer',
            minimum: 10,
            maximum: 1440,
            description: '活跃文件窗口（分钟），默认 60'
          },
          growthDays: {
            type: 'integer',
            minimum: 1,
            maximum: 30,
            description: '增长统计窗口（天），默认 7'
          },
          logRetentionDays: {
            type: 'integer',
            minimum: 1,
            maximum: 365,
            description: '日志保留天数，默认 7'
          },
          archiveRetentionDays: {
            type: 'integer',
            minimum: 1,
            maximum: 365,
            description: '历史制品保留天数，默认 30'
          },
          largeFileMb: {
            type: 'integer',
            minimum: 1,
            maximum: 102400,
            description: '大文件阈值（MB），默认 512'
          },
          largeFileAgeDays: {
            type: 'integer',
            minimum: 1,
            maximum: 365,
            description: '大文件保留天数，默认 7'
          }
        },
        required: ['connectionId', 'roots'],
        additionalProperties: false
      },
      handler: guarded('ops_storage_scan', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const roots = input.roots
        if (!Array.isArray(roots) || roots.length === 0 || roots.some((item) => typeof item !== 'string')) {
          throw new Error('roots 必须是非空字符串数组')
        }
        const report = await scanStorage(
          {
            connectionId,
            roots: roots as string[],
            ...storageAdvancedInput(input)
          },
          { scope: options.scope() }
        )
        return {
          displayedIn: 'chat',
          note: '报告来自只读 du / find 采集。回复先给结论与预计释放空间，再概述候选与采集失败；失败、权限不足或截断必须明确说明，不要声称「没有异常」或自行执行删除。',
          report,
          scopeLimited: options.scope() !== null
        }
      })
    },
    {
      name: 'ops_storage_cleanup',
      description:
        '清理指定 SSH 主机上经用户确认的存储候选（写操作，必须界面审批）。只接受扫描根目录内的绝对文件路径，逐项复查存在性、软链接与活跃窗口后执行 rm -f，不递归、不展开通配符。执行复用脚本两阶段审批与审计；完成后重新扫描并返回删除、跳过、失败与复查结果。受保护路径和活跃文件不会被删除；审批拒绝、超时或无界面时不执行。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          roots: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            maxItems: 5,
            description: '与扫描一致的绝对路径根目录，用于校验路径归属'
          },
          paths: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            maxItems: 200,
            description: '要清理的绝对文件路径，必须位于 roots 内'
          },
          maxDepth: {
            type: 'integer',
            minimum: 1,
            maximum: 5,
            description: '复查用扫描深度，默认 3'
          },
          activeMinutes: {
            type: 'integer',
            minimum: 10,
            maximum: 1440,
            description: '活跃文件窗口（分钟），默认 60'
          },
          growthDays: {
            type: 'integer',
            minimum: 1,
            maximum: 30,
            description: '复查增长窗口（天），默认 7'
          },
          logRetentionDays: {
            type: 'integer',
            minimum: 1,
            maximum: 365,
            description: '复查日志保留天数，默认 7'
          },
          archiveRetentionDays: {
            type: 'integer',
            minimum: 1,
            maximum: 365,
            description: '复查历史制品保留天数，默认 30'
          },
          largeFileMb: {
            type: 'integer',
            minimum: 1,
            maximum: 102400,
            description: '复查大文件阈值（MB），默认 512'
          },
          largeFileAgeDays: {
            type: 'integer',
            minimum: 1,
            maximum: 365,
            description: '复查大文件保留天数，默认 7'
          }
        },
        required: ['connectionId', 'roots', 'paths'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_storage_cleanup', async (input, markApproval) => {
        const connectionId = requiredString(input, 'connectionId')
        const roots = input.roots
        const paths = input.paths
        if (!Array.isArray(roots) || roots.length === 0 || roots.some((item) => typeof item !== 'string')) {
          throw new Error('roots 必须是非空字符串数组')
        }
        if (!Array.isArray(paths) || paths.length === 0 || paths.some((item) => typeof item !== 'string')) {
          throw new Error('paths 必须是非空字符串数组')
        }

        const prepareInput = {
          connectionId,
          roots: roots as string[],
          paths: paths as string[],
          ...storageAdvancedInput(input)
        }

        const preview = await prepareStorageCleanup(prepareInput, {
          origin: 'agent',
          scope: options.scope()
        })
        if (preview.targets.length === 0) {
          const detail = preview.rejected
            .slice(0, 5)
            .map((item) => `${item.path}：${item.reason}`)
            .join('；')
          throw new Error(`没有可清理的文件${detail ? `：${detail}` : ''}`)
        }

        const approved = await options.requestApproval({
          title: `清理 ${preview.targets.length} 个存储文件`,
          kind: 'execute',
          connectionId: preview.connectionId,
          detail: [
            `目标：${preview.connectionName}（${preview.env}）`,
            `根目录：${prepareInput.roots.join('、')}`,
            `清理文件：${preview.targets.length} 个，合计 ${formatStorageBytes(preview.totalBytes)}`,
            `活跃窗口：${preview.activeMinutes} 分钟`,
            `拒绝项：${preview.rejected.length} 个`,
            '',
            '----- 清理脚本 -----',
            preview.script,
            ...(preview.rejected.length > 0
              ? [
                  '',
                  '----- 未通过检查 -----',
                  ...preview.rejected.slice(0, 10).map((item) => `${item.path}：${item.reason}`)
                ]
              : [])
          ].join('\n')
        })
        if (!approved) {
          markApproval('denied')
          throw new Error('用户拒绝清理，已取消')
        }
        markApproval('allowed')

        const result = await executeStorageCleanup({
          cleanupId: preview.cleanupId,
          approvalId: randomUUID()
        })
        const recheck = result.recheck
        return {
          displayedIn: 'chat',
          note: '清理结果来自逐项脚本输出与执行后复查。回复必须区分删除、跳过、失败与结果不确定；失败或部分完成时提示人工核对，不要声称已完全释放空间。',
          cleanup: {
            runId: result.runId,
            status: result.status,
            exitCode: result.exitCode,
            removedCount: result.removedCount,
            removedBytes: result.removedBytes,
            skippedCount: result.skippedCount,
            failedCount: result.failedCount,
            note: result.note,
            recheck: recheck
              ? {
                  generatedAt: recheck.generatedAt,
                  headline: recheck.headline,
                  summary: recheck.summary,
                  warnings: recheck.warnings.slice(0, 10)
                }
              : null,
            ...(result.recheckError ? { recheckError: result.recheckError } : {})
          },
          results: result.results.slice(0, 50),
          resultsTruncated: result.results.length > 50,
          rejected: preview.rejected.slice(0, 20)
        }
      })
    },
  ]
}
