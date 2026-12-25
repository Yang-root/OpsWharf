import { compareMemory, isMemoryComparison, memoryFollowUp, type MemoryRow } from './memory-comparison'
import { definitionAnswer, isDefinition, isGeneralGuide, routeDialogue, type DeliveredTurn } from './dialogue'
import { responseGuide } from './response-guide'
import { conciseExplanation, imageBuildQuestion, isConceptQuestion, isMemorySnapshot, memoryAnswer } from './answer-routing'
import { AsyncLocalStorage } from 'node:async_hooks'
import { maskSensitive } from './mask'
import { AcpCycle, type ToolAttempt } from './agent-task/acp-cycle'
import { defaultTaskBudget } from '../models/agent-task.repository'
import { AdmissionWindow } from '../services/operation-limits'
import { learningContext } from '../services/learning.service'
import { createHash, randomUUID } from 'node:crypto'
import { app, BrowserWindow, type WebContents } from 'electron'
import type {
  AgentTaskScope,
  AiApprovalInput,
  AiApprovalOption,
  AiApprovalOptionKind,
  AiApprovalRequest,
  AiApprovalRisk,
  AiExpertRole,
  AiCopilotInput,
  AiEvent,
  AiGovernancePolicy,
  AiMemorySummary,
  AiMode,
  AiPolicyInput,
  AiPromptInput,
  AiSessionInput,
  AiStartResult,
  AiStatus,
  AiUsageSummary,
  ChangePreviewSummary,
  Environment
} from '../../shared/api'
import { setSecret } from '../models/secret.store'
import { readConnections } from '../models/connection.repository'
import {
  readAiModelSettings,
  readConfiguredProviderKeys,
  readProviderApiKey
} from '../models/ai-model-settings.store'
import { listScheduledRuns } from '../models/scheduled-task.repository'
import { copilotKnowledge } from './copilot-knowledge'
import { AcpClient, type AcpExitInfo } from './acp-client'
import { appendAiAudit, summarizeAuditArgs } from './audit'
import { buildCopilotPrompt } from './copilot'
import { resolvePromptAttachments } from '../services/attachment.service'
import {
  buildPromptBlocks,
  shouldRetryWithoutImages,
  type PromptContentBlock,
  type PromptImage
} from './prompt-blocks'
import { normalizePolicy, isWriteToolDenied, findDeniedWriteTools } from './governance.model'
import { isPreApprovalBlockedError, isSha256Hex } from '../services/change-preview.model'
import { readGovernancePolicy, writeGovernancePolicy } from './governance.store'
import { summarizeRecentRunForConnection } from './history-context'
import { startMcpServer, type McpServerHandle } from './mcp/server'
import { createOpsTools, type AgentApprovalInput } from './mcp/tools'
import {
  buildAgentMemoryBlock,
  buildCopilotMemoryBlock,
  toMemoryEntry
} from './memory.model'
import {
  clearConnectionMemories,
  listConnectionMemories,
  upsertConnectionMemory
} from './memory.store'
import {
  classifyApprovalRisk,
  decidePermission,
  pickPermissionOption,
  type PermissionOptionInfo
} from './policy'
import { DEEPSEEK_PROVIDER_ID, findProvider, providerSecretId, resolveActiveModel } from './model-settings'
import { buildLaunchConfig, ensureOpsProfile, resolveDshVersion } from './profile'
import { composeRolePrompt } from './roles'
import { buildAgentTaskContract, type AgentTaskContract } from './cross-module'
import { fileReceipt } from './agent-task/delivery'
import { acpToolFailure, batchIssue, unchangedTarget } from './agent-task/acp-outcome'
import { validateTaskScope, type ScopeRequest } from './task-scope'
import { planModelAlignment } from './session-model'
import { readPersistedSessions, writePersistedSessions } from './session-store'
import { AiUsageTracker, emptyUsageStats } from './usage.model'
import { clearPersistedUsage, readPersistedUsage, writePersistedUsage } from './usage.store'
import { agentTaskService } from '../services/agent-task.service'

const PROTOCOL_VERSION = 1
const PROMPT_TIMEOUT_MS = 30 * 60 * 1000
const APPROVAL_KINDS = new Set<AiApprovalOptionKind>([
  'allow_once',
  'reject_once',
])

/** P3：审批前校验预演摘要：必须为 ready、未过期、无阻断性冲突且与审批绑定哈希一致。 */
export function isApprovalPreviewValid(
  input: Pick<AgentApprovalInput, 'preview' | 'planHash'>,
  contextPlanHash?: unknown,
  now = Date.now()
): boolean {
  if (!input.preview) return true
  if (input.preview.status !== 'ready' || input.preview.expiresAt <= now) return false
  if (input.preview.conflicts?.some((c) => c.severity === 'blocking')) return false
  if (input.planHash && input.preview.planHash !== input.planHash) return false
  if (isSha256Hex(contextPlanHash) && input.preview.planHash !== contextPlanHash) return false
  return true
}

function contentText(content: unknown): string {
  if (!content || typeof content !== 'object') return ''
  const block = content as { type?: unknown; text?: unknown }
  return block.type === 'text' && typeof block.text === 'string' ? block.text : ''
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function isTodoWriteTool(title: string): boolean {
  const name = title.trim().toLowerCase()
  return name === 'todo_write' || name.endsWith('__todo_write') || name.endsWith(':todo_write')
}

/** 从 ACP tool_call.rawInput 中读取模型通过 todo_write 维护的步骤清单。 */
function extractTodoItems(
  rawInput: unknown
): Array<{ content?: unknown; status?: unknown }> | null {
  let input = rawInput
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input) as unknown
    } catch {
      return null
    }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const todos = (input as Record<string, unknown>).todos
  if (!Array.isArray(todos)) return null
  const items = todos
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({ content: item.content, status: item.status }))
  return items.length > 0 ? items : null
}

/** 从工具结果提取一行脱敏前摘要，只读取标量字段，不把数据行写入任务事件。 */
function taskToolSummary(name: string, result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return undefined
  const data = result as Record<string, unknown>
  for (const key of ['summary', 'message', 'conclusion']) {
    const value = data[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  for (const key of ['rowCount', 'returnedRows']) {
    const value = data[key]
    if (typeof value === 'number' && Number.isFinite(value)) return `${name} 返回 ${value} 行`
  }
  return undefined
}

/** 工具名称、描述或参数变化时指纹变化，用于避免恢复带旧工具集的 Agent 会话。 */
function toolsFingerprint(tools: readonly { name: string; description: string; inputSchema: Record<string, unknown> }[]): string {
  return createHash('sha1')
    .update(
      tools
        .map((tool) => `${tool.name}:${tool.description}:${JSON.stringify(tool.inputSchema)}`)
        .sort()
        .join('|')
    )
    .digest('hex')
    .slice(0, 16)
}

class AiEngine {
  saveInspectionPlan?: import('./mcp/inspection-plan').SavePlan
  private current: AiStatus = {
    state: 'stopped',
    configured: false,
    version: null,
    provider: null,
    model: null,
    error: null,
    imageInput: false
  }

  /** 当前模型是否声明图像输入；由 initialize 结果决定，运行期失败时降级 */
  private imageInput = false

  private owner: WebContents | null = null
  private client: AcpClient | null = null
  private mcp: McpServerHandle | null = null
  private sessions = new Map<string, AiMode>()
  private agentSessionId: string | null = null
  private copilotSessionId: string | null = null
  private scope: ReadonlySet<string> = new Set()
  private task?: ScopeRequest & { taskContract?: AgentTaskContract }
  private taskController?: AbortController
  private inflight = new Set<string>()
  /** 当前 Agent 会话对应的任务编号（ACP 适配器写入目标） */
  private agentTaskId: string | null = null
  private cycle?: AcpCycle
  private explaining = false
  private samplingMemory = false
  private intendedHost?: {sessionId:string, name:string}
  private lastComparison?: {sessionId:string, scope:string, rows:MemoryRow[]}
  private readMetrics?: (input: Record<string,unknown>) => Promise<unknown>
  private localTurn?: DeliveredTurn
  private delivered?: DeliveredTurn
  private rememberScope?: string
  private rememberSteps?: string
  private definition?: {sessionId: string, body: string}
  private readonly execution = new AsyncLocalStorage<{
    cycle: AcpCycle; attempt: ToolAttempt; tool: string; write: boolean; input: Record<string,unknown>
  }>()
  private acpToolTitles = new Map<string, string>()
  /** 内部待办工具调用，仅同步任务步骤清单，不作为用户可见工具条目展示 */
  private acpHiddenToolCalls = new Set<string>()
  private approvalTasks = new Map<string, string>()
  /** 后台分析会话：无 MCP 工具、无审批，只收集文本。 */
  private analyses = new Map<string, { chunks: string[] }>()
  private approvals = new Map<
    string,
    {
      resolve: (optionId: string | null) => void
      timer: NodeJS.Timeout
      optionIds: Set<string>
      request: AiApprovalRequest
      owner: WebContents
      expiresAt: number
    }
  >()
  private startPromise: Promise<AiStartResult> | null = null
  private stopping = false
  private version: string | null | undefined
  private usage = new AiUsageTracker()
  private policy: AiGovernancePolicy = {
    deniedWriteTools: [],
    requireProdConfirm: true,
    subagentEnabled: false
  }
  private policyLoaded = false

  async getStatus(): Promise<AiStatus> {
    if (this.version === undefined) this.version = resolveDshVersion()
    const settings = await readAiModelSettings()
    const active = resolveActiveModel(settings)
    const key = await readProviderApiKey(active.providerId)
    this.current.configured = Boolean(key)
    this.current.provider = active.providerId
    this.current.model = active.modelId
    this.current.version = this.version
    return { ...this.current }
  }

  /** 兼容旧界面：单一 Key 入口映射到内置 DeepSeek 提供商。 */
  async setApiKey(apiKey: string): Promise<AiStatus> {
    const key = apiKey.trim()
    if (!key) throw new Error('API Key 不能为空')
    await setSecret(providerSecretId(DEEPSEEK_PROVIDER_ID), key)
    await clearPersistedUsage()
    await this.stop()
    return this.getStatus()
  }

  /** 幂等启动：Agent 与 Copilot 两个会话都可用时直接复用。 */
  async start(owner: WebContents): Promise<AiStartResult> {
    this.owner = owner
    if (this.current.state === 'ready' && this.agentSessionId && this.copilotSessionId) {
      return { sessionId: this.agentSessionId, copilotSessionId: this.copilotSessionId }
    }
    if (this.startPromise) return this.startPromise

    this.startPromise = this.doStart()
    try {
      return await this.startPromise
    } finally {
      this.startPromise = null
    }
  }

  private readonly agentStarts=new AdmissionWindow(20)

  async prompt(input: AiPromptInput): Promise<{ accepted: true; taskId?: string }> {
    const sessionId = this.agentSessionId
    if (!this.client || !sessionId) throw new Error('AI 引擎尚未启动')
    if (input.sessionId !== sessionId || this.sessions.get(sessionId) !== 'agent') {
      throw new Error('会话不存在或已失效')
    }

    const text = input.text.trim()
    const resolved = await resolvePromptAttachments(input.attachmentIds ?? [], text, this.imageInput)
    if (!text && resolved.textBlocks.length === 0 && resolved.images.length === 0) {
      throw new Error('消息不能为空')
    }
    if (!text && !this.imageInput && resolved.images.length > 0) {
      throw new Error('当前模型未启用图片读取，请补充文字说明')
    }
    if (this.inflight.has(sessionId)) {
      throw new Error('上一条消息仍在处理，请稍候或先停止')
    }

    // 每次 prompt 覆盖作用域与任务约定，prompt 期间保持不变
    const {scope,targets,notice} = await validateTaskScope(input)
    const taskContract = buildAgentTaskContract({
      text,
      authorizedCount: scope.size,
      incidentReferenced: input.taskScope?.incident !== undefined
    })
    const standalone = !input.attachmentIds?.length && !input.taskScope?.incident
    const scopeKey = JSON.stringify([targets,input.taskScope?.moduleAdmin])
    const last = this.localTurn ?? this.delivered
    const previous = last?.sessionId === sessionId && last.scope === scopeKey ? last : undefined
    const follow = standalone ? routeDialogue(text,previous) : {}
    const comparison = this.lastComparison
    const lookup = standalone && comparison?.sessionId === sessionId && comparison.scope === scopeKey
      ? memoryFollowUp(text,comparison.rows) : undefined
    let clarification = lookup ?? follow.reply ?? (standalone ? imageBuildQuestion(text) : undefined)
    const compare = standalone && isMemoryComparison(text)
    const snapshot = compare || standalone && isMemorySnapshot(text) && targets.length <= 1
    const explain = standalone && taskContract.mode === 'read_only' && (isDefinition(text) || isConceptQuestion(text) ||
      /^(?:你好[！!。]?|谢谢[！!。]?|你能做什么[？?]?|.*(?:是什么|是什么意思|只给命令)[？?。]?)$/.test(text) &&
      !/当前|这台|我的|最近|查一下|状态|刚才|现场/.test(text))
    const context = !follow.instruction && previous && previous === this.localTurn &&
      /^(?:那|这个|这样|刚才|继续|是的|步骤|教程|怎么|如何|给我|帮我|在|实际|想|正常)/.test(text)
      ? '\n上一轮本地问答，仅作上下文，不代表当前状态或授权。' + JSON.stringify(previous.question + ' ' + previous.answer) : ''
    const tutorial = standalone && taskContract.mode !== 'change' &&
      /镜像/.test(text + context) && /构建|打包|制作/.test(text + context) &&
      /如何|怎么|步骤|教程|手把手|我自己|只给命令/.test(text)
    const goal = tutorial && context && !/镜像/.test(text) ? previous!.question + '，' + text : text
    const guide = standalone && taskContract.mode !== 'change' && !taskContract.deliveryChannels.length &&
      !taskContract.scheduledRequest && isGeneralGuide(text)
    // A conversational target change never edits the workspace selection or lends authority to the old host.
    const intended = this.intendedHost?.sessionId === sessionId ? this.intendedHost : undefined
    const useSelection = !!intended && standalone && /^(?:就|改为|仍然|还是)?(?:按|使用|用)(?:当前|现在)(?:已)?(?:选中|选择)的(?:连接|主机|目标|服务器)[。！!]*$/.test(text)
    if (useSelection) clarification = '后续以工作区选中的连接为准。本轮没有执行操作。'
    const needsHost = !!intended && standalone && !useSelection && !clarification && !follow.instruction &&
      !explain && !guide && !tutorial && (taskContract.mode === 'change' || snapshot ||
        /查一下|查询|查看|检查|采集|巡检|负载|用了多少|情况怎么样/.test(text))
    if (needsHost) {
      const selected = targets.length === 1 ? (await readConnections()).find(item=>
        item.id===targets[0].id && item.updatedAt===targets[0].updatedAt) : undefined
      if (!selected || selected.name.replace(/\s/g,'') !== intended.name.replace(/\s/g,'')) {
        clarification = '上次提到的 '+intended.name+' 与当前任务范围无法对应，未访问主机。请选中目标连接，或明确说“使用当前选中的主机”。'
      }
    }
    const guidance = tutorial || guide ? '请只讲解方法，不执行操作。\n' + responseGuide(goal) : taskContract.promptBlock
    const simple = follow.instruction || guide || tutorial || clarification || (snapshot && !!this.readMetrics) || explain
    const learning = simple ? {block:'',refs:[]} : await learningContext(text,scope)
    const prompt = simple
      ? (follow.instruction ?? (guidance + context)) + '\n用户问题：' + text
      : await this.buildAgentPrompt(
        composeRolePrompt(input.role, text) + context + '\n\n' + notice + '\n\n' + taskContract.promptBlock + (learning.block ? '\n\n'+learning.block : ''),
        scope
      )
    // 等待记忆读取期间可能有新请求，重新检查避免覆盖作用域
    if (this.inflight.has(sessionId)) {
      throw new Error('上一条消息仍在处理，请稍候或先停止')
    }
    if (this.agentSessionId !== sessionId) throw new Error('会话已切换，请重新发送')
    if(!this.agentStarts.take()) {
      const message='限流，Agent 任务已达到每分钟 20 次'
      await appendAiAudit({at:new Date().toISOString(),source:'agent',tool:'agent:prompt',sessionId,status:'error',durationMs:0,error:message})
      throw Error(message)
    }
    if (follow.targetName) this.intendedHost = {sessionId,name:follow.targetName}
    else if (useSelection || needsHost && !clarification) this.intendedHost = undefined
    this.localTurn = undefined
    this.delivered = undefined
    if (!lookup) this.lastComparison = undefined
    if (clarification || (snapshot && !targets.length)) {
      const answer = clarification ?? (compare ? '请先在任务范围里选中要比较的 SSH 主机。' : '请先在任务范围里选一台 SSH 主机，我才能读取当前内存用量。')
      if (!lookup) this.localTurn = {sessionId,scope:scopeKey,question:text,answer}
      this.emit({type:'delta',mode:'agent',sessionId,text:answer})
      this.emit({type:'done',mode:'agent',sessionId,stopReason:'end_turn'})
      return {accepted:true}
    }
    this.explaining = explain || tutorial || guide || !!follow.instruction
    this.rememberSteps = follow.steps
    this.rememberScope = standalone ? scopeKey : undefined
    this.scope = scope
    this.taskController = new AbortController()
    this.cycle = new AcpCycle(goal, defaultTaskBudget(), {targets,incident:input.taskScope?.incident}, taskContract.mode === 'change')
    this.task = {
      scopeConnectionIds:[...scope],
      taskScope:{targets,incident:input.taskScope?.incident,moduleAdmin:input.taskScope?.moduleAdmin},
      taskContract
    }
    try {
      // 适配器异常不影响 Agent 对话主链路；没有任务卡时仍按原行为执行
      if (!this.explaining) this.beginAgentTask(text || '处理附件请求', input.role, targets, input.taskScope?.incident,learning.refs)
      if (snapshot && this.readMetrics) {
        this.samplingMemory = true
        void this.answerMemory(sessionId, targets, compare, scopeKey, this.cycle, this.readMetrics)
      } else this.dispatchAttachments('agent', sessionId, prompt, resolved.textBlocks.map((item) => item.text), resolved.images)
    } catch (error) {
      this.clearTask()
      this.finishAgentTask('failed', errorMessage(error))
      throw error
    }
    return { accepted: true, ...(this.agentTaskId ? { taskId: this.agentTaskId } : {}) }
  }

  /** Only the scoped read handler supplies values. Never pass connection records to the model. */
  private async answerMemory(sessionId: string, targets: AgentTaskScope['targets'], compare: boolean,
    scope: string, cycle: AcpCycle,
    read: (input: Record<string,unknown>) => Promise<unknown>): Promise<void> {
    this.inflight.add(sessionId)
    cycle.budget.usedModelCalls = 0
    let answer: string | undefined
    let success = false
    let failure = '本次采样没有有效的内存用量和总量，无法计算使用率。'
    try {
      if (compare) {
        const connections = await readConnections()
        const selected = targets.map(({id,updatedAt})=>{
          const host=connections.find(item=>item.id===id && item.updatedAt===updatedAt)
          if (!host) throw Error('连接已更新，请刷新任务范围')
          return {id,name:host.name,ssh:host.type==='ssh'}
        })
        const result = await compareMemory(selected,{
          read,
          active:()=>cycle===this.cycle && !cycle.blocked && !cycle.timedOut &&
            cycle.budget.usedToolCalls<cycle.budget.maxToolCalls,
          backoff:async()=>{
            this.emit({type:'notice',mode:'agent',sessionId,message:'仅重试本次超时或断开的目标。'})
            await new Promise(resolve=>setTimeout(resolve,350))
          }
        })
        if (cycle !== this.cycle) return
        if (this.agentTaskId) agentTaskService.updateAcpBudget(this.agentTaskId,cycle.budget)
        success=result.complete
        this.lastComparison = {sessionId,scope,rows:result.rows}
        this.finishAgentTask(success?'succeeded':'failed',result.summary)
        this.emit({type:'delta',mode:'agent',sessionId,text:result.answer})
        return
      }
      const connectionId=targets[0].id
      for (let attempt = 0; attempt < 2 && cycle === this.cycle; attempt++) {
        try {
          const sample = await read({connectionId})
          answer = memoryAnswer(sample)
          break
        } catch (cause) {
          const reason = errorMessage(cause)
          if (attempt || cycle.blocked || !/超时|timed? ?out|ECONNRESET/i.test(reason)) {
            failure = '未能读取当前内存。' + maskSensitive(reason).slice(0,160)
            break
          }
          this.emit({type:'notice',mode:'agent',sessionId,message:'采样超时或连接中断，正在重新读取同一台主机。'})
          await new Promise(resolve => setTimeout(resolve,350))
        }
      }
      if (cycle !== this.cycle) return
      if (this.agentTaskId) agentTaskService.updateAcpBudget(this.agentTaskId,cycle.budget)
      success=!!answer
      if (answer) this.localTurn = {sessionId,scope,question:cycle.goal,answer}
      this.finishAgentTask(answer ? 'succeeded' : 'failed',answer ?? failure)
      this.emit({type:'delta',mode:'agent',sessionId,text:answer ?? failure})
    } catch (cause) {
      if (cycle === this.cycle) {
        this.finishAgentTask('failed',errorMessage(cause))
        this.emit({type:'error',mode:'agent',sessionId,message:'采样记录异常，请重新核对。'})
      }
    } finally {
      this.inflight.delete(sessionId)
      const active = cycle === this.cycle
      if (active) this.clearTask()
      if (this.sessions.has(sessionId)) this.emit({type:'done',mode:'agent',sessionId,
        stopReason:active ? (success ? 'end_turn' : 'failed') : 'cancelled'})
      this.reloadIfIdle()
    }
  }

  async copilot(input: AiCopilotInput): Promise<{ accepted: true }> {
    const sessionId = this.copilotSessionId
    if (!this.client || !sessionId) throw new Error('AI 引擎尚未启动')
    if (this.sessions.get(sessionId) !== 'copilot') throw new Error('Copilot 会话不存在或已失效')

    const text = input.text.trim()
    const resolved = await resolvePromptAttachments(input.attachmentIds ?? [], text, this.imageInput)
    if (!text && resolved.textBlocks.length === 0 && resolved.images.length === 0) {
      throw new Error('消息不能为空')
    }
    if (!text && !this.imageInput && resolved.images.length > 0) {
      throw new Error('当前模型未启用图片读取，请补充文字说明')
    }

    if (sessionId !== this.copilotSessionId || this.inflight.has(sessionId)) throw Error('Copilot 会话已变化，请重试')
    if (!input.attachmentIds?.length && isDefinition(text)) {
      this.definition = {sessionId,body:''}
      try {
        this.dispatchAttachments('copilot',sessionId,
          '这是一道独立的概念题。用一小段话解释含义和关键区别，不引用工作区或先前结果，不附命令或代码块。\n'+text,[],[])
        return {accepted:true}
      } catch (cause) {
        this.definition = undefined
        throw cause
      }
    }
    const memoryBlock = await this.buildCopilotMemoryBlock(input.context?.connectionId)
    // 不连接服务器、不调用工具：把本地知识库检索结果直接拼进提示词，供模型引用作答
    const knowledgeBlock = await copilotKnowledge(text,input.context?.connectionId)
    const connectionId = input.context?.connectionId
    let relations: string[] = []
    const prompt = await buildCopilotPrompt({ ...input, text }, memoryBlock, knowledgeBlock, links => { relations = links })
    if (sessionId !== this.copilotSessionId || this.inflight.has(sessionId)) throw Error('Copilot 会话已变化，请重试')
    if (connectionId && input.context?.kind === 'sql') {
      this.emit({type:'copilot_relations',sessionId,connectionId,relations})
    }
    this.dispatchAttachments('copilot', sessionId, prompt, resolved.textBlocks.map((item) => item.text), resolved.images)
    return { accepted: true }
  }

  /**
   * 后台分析：独立会话、不挂载任何 MCP 工具、不弹审批，只返回模型文本。
   * 无窗口或引擎无法启动时直接抛错，由调用方标记为不可用。
   */
  async analyze(
    promptText: string,
    timeoutMs = 90_000
  ): Promise<{ text: string; model: string | null }> {
    const text = promptText.trim()
    if (!text) throw new Error('分析内容不能为空')

    const owner = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed())?.webContents
    if (!owner) throw new Error('没有可用窗口，无法启动 AI 引擎')
    await this.start(owner)

    const client = this.client
    if (!client) throw new Error('AI 引擎尚未启动')
    const sessionId = await this.newSession(client, app.getPath('home'), [], '巡检分析')
    this.analyses.set(sessionId, { chunks: [] })
    // 超时后主动取消，避免模型继续生成占用额度
    const timer = setTimeout(() => {
      try {
        client.notify('session/cancel', { sessionId })
      } catch {
        // 连接已断开时不追加错误
      }
    }, timeoutMs)
    timer.unref?.()

    try {
      await client.request<{ stopReason?: string }>(
        'session/prompt',
        { sessionId, prompt: [{ type: 'text', text }] },
        timeoutMs
      )
      const collected = this.analyses.get(sessionId)?.chunks.join('').trim() ?? ''
      if (!collected) throw new Error('AI 未返回分析内容')
      this.usage.noteRequest('agent')
      this.publishUsage()
      return { text: collected, model: this.current.model }
    } finally {
      clearTimeout(timer)
      this.analyses.delete(sessionId)
      // 分析会话是短生命周期，结束后主动关闭避免在子进程中累积
      await client.request('session/close', { sessionId }, 2000).catch(() => {})
      this.reloadIfIdle()
    }
  }

  /** 记忆读取或注入失败时退回原始文本，记忆不阻断对话。 */
  private async buildAgentPrompt(
    text: string,
    scope: ReadonlySet<string> | null
  ): Promise<string> {
    try {
      const [entries, connections] = await Promise.all([
        listConnectionMemories(),
        readConnections()
      ])
      const map = new Map(
        connections.map((item) => [
          item.id,
          { name: item.name, type: item.type, env: item.env }
        ])
      )
      const block = buildAgentMemoryBlock(entries, map, scope)
      return block ? `${text}\n\n${block}` : text
    } catch {
      return text
    }
  }

  /** Copilot 只带当前连接记忆与最近一次任务运行摘要。 */
  private async buildCopilotMemoryBlock(
    connectionId: string | undefined
  ): Promise<string | undefined> {
    if (!connectionId) return undefined
    try {
      const [items, memories, runs] = await Promise.all([
        readConnections(),
        listConnectionMemories(),
        listScheduledRuns({ limit: 50 })
      ])
      const connection = items.find((item) => item.id === connectionId)
      if (!connection) return undefined
      const block = buildCopilotMemoryBlock({
        connection: {
          id: connection.id,
          name: connection.name,
          type: connection.type,
          env: connection.env
        },
        entry: memories.find((item) => item.connectionId === connectionId) ?? null,
        recentRun: summarizeRecentRunForConnection(runs, connectionId, null)
      })
      return block || undefined
    } catch {
      return undefined
    }
  }

  async cancel(input: AiSessionInput): Promise<void> {
    if (!this.client || !this.sessions.has(input.sessionId)) return
    if (this.agentSessionId === input.sessionId) {
      this.delivered = undefined
      this.localTurn = undefined
      this.clearTask()
      this.finishAgentTask('cancelled', '用户已取消任务')
    }
    this.client.notify('session/cancel', { sessionId: input.sessionId })
  }

  /** 界面审批结果；null 表示拒绝。 */
  respondApproval(input: AiApprovalInput, sender?: WebContents): void {
    const pending = this.approvals.get(input.id)
    if (!pending) throw new Error('审批请求不存在或已过期')
    if (sender && sender !== pending.owner) throw Error('审批窗口已变化')
    const expired = Date.now() >= pending.expiresAt || pending.owner !== this.owner || pending.owner.isDestroyed()
    if (expired) input = {id:input.id,optionId:null}
    if (input.optionId !== null && (!pending.optionIds.has(input.optionId) || input.revise)) {
      throw new Error('无效的审批选项')
    }

    const allowed = pending.request.options.some(option =>
      option.optionId === input.optionId && option.kind === 'allow_once')
    if (allowed && pending.request.requiresProdConfirm && input.confirmedProd !== true) {
      throw new Error('生产或高风险操作需要二次确认')
    }
    clearTimeout(pending.timer)
    this.approvals.delete(input.id)
    const approvalTask = this.approvalTasks.get(input.id)
    this.approvalTasks.delete(input.id)
    const recorded = approvalTask && agentTaskService.recordAcpApproval(approvalTask, {
      approvalId: input.id,
      title: pending.request.title,
      actionHash: pending.request.planHash,
      previewHash: pending.request.preview?.previewHash,
      revise: input.revise === true,
      status: expired ? 'expired' : allowed ? 'allowed' : 'denied',
      risk: pending.request.risk,
      env: pending.request.env,
      requiresProdConfirm: pending.request.requiresProdConfirm,
      detail: pending.request.detail
    })
    if (this.cycle && (!allowed || !recorded)) {
      this.cycle.revise = input.revise === true && !!recorded
      this.cycle.blocked = !recorded ? '审批记录不可用，已停止变更'
        : expired ? '审批已失效，未执行' : input.revise ? '已退回修改，变更未执行' : '已拒绝本次操作，不再申请'
    }
    pending.resolve(allowed && recorded ? input.optionId : null)
  }

  /** 停止子进程与 MCP server；退出应用与切换 Key 时调用。 */
  private reloadWhenIdle = false

  deferModelReload() {
    this.reloadWhenIdle = true
    this.reloadIfIdle()
  }

  private reloadIfIdle() {
    if (this.reloadWhenIdle && !this.inflight.size && !this.analyses.size && !this.stopping) {
      void this.stop().catch(() => this.updateCurrent({state:'error',error:'切换模型后请重新启动 AI'}))
    }
  }

  async stop(): Promise<void> {
    this.reloadWhenIdle = false
    this.stopping = true
    const client = this.client
    const active = [...this.sessions.keys(), ...this.analyses.keys()]

    if (client) {
      for (const sessionId of active) {
        try {
          client.notify('session/cancel', { sessionId })
          await client.request('session/close', { sessionId }, 2000)
        } catch {
          // 会话可能已结束或子进程已退出
        }
      }
    }

    await this.cleanup()
    this.stopping = false
    this.updateCurrent({ state: 'stopped', error: null, model: null })
    await this.publishStatus()
  }

  private async doStart(): Promise<AiStartResult> {
    const settings = await readAiModelSettings()
    const active = resolveActiveModel(settings)
    const provider = findProvider(settings, active.providerId)
    const apiKey = await readProviderApiKey(active.providerId)
    if (!apiKey) {
      throw new Error(`请先为 ${provider?.label ?? active.providerId} 配置 API Key`)
    }
    const modelKey = `${active.providerId}/${active.modelId}`

    this.updateCurrent({ state: 'starting', error: null })
    await this.publishStatus()

    try {
      await this.loadPolicy()
      await ensureOpsProfile(this.policy.subagentEnabled, settings)

      const tools = createOpsTools({
        planContext: () => {
          const task = this.task
          const save = this.saveInspectionPlan
          if (!task || !save) return
          return { save, validate: async () => {
            await validateTaskScope(task)
            if (task !== this.task || isWriteToolDenied(this.policy, 'ops_create_inspection_plan'))
              throw new Error('任务或权限已变化，请重新确认')
          }}
        },
        scope: () => this.scope,
        moduleAdmin: () => this.task?.taskScope?.moduleAdmin === true,
        scopeRevision: id => this.task?.taskScope?.targets.find(target => target.id === id)?.updatedAt,
        taskId: () => this.agentTaskId ?? undefined,
        taskSignal: () => this.taskController?.signal,
        audit: (entry) =>
          appendAiAudit({ ...entry, sessionId: this.agentSessionId ?? undefined }),
        requestApproval: (request) => this.requestAgentApproval(request),
        publishWorkspace: (action) => {
          if (this.samplingMemory) return
          this.emit({
            type: 'workspace',
            mode: 'agent',
            sessionId: this.agentSessionId ?? '',
            action
          })
        },
        getPolicy: () => this.policy,
        taskWriteBlock: () => this.task?.taskContract?.writeBlockedReason ?? this.cycle?.writeBlock ?? null,
        remember: (input) => {
          void upsertConnectionMemory(input)
        }
      })
      // Copilot 不挂载任何 MCP server：不需要连接服务器，只依据知识库与通用运维知识作答
      // 子代理开关会改变 dsh 内置工具集，需参与指纹以触发新会话
      const agentToolsHash = `${toolsFingerprint(tools)}-sa${
        this.policy.subagentEnabled ? '1' : '0'
      }`
      const scopedTools = tools.map(tool => ({
        ...tool,
        handler: async (input: Record<string,unknown>) => {
          const task = this.task
          if (!task || this.explaining) throw new Error('当前没有现场取证任务')
          const taskId = this.agentTaskId
          const cycle = this.cycle
          if (!cycle) throw Error('任务已结束')
          const binding = taskId ? agentTaskService.acpBinding(taskId) : null
          let attempt: ToolAttempt | undefined
          let delegated=false
          const startedAt = Date.now()
          try {
            await validateTaskScope(task)
            if (this.task !== task || cycle !== this.cycle) throw new Error('任务已切换，请重新确认范围')
            if (tool.write && (!binding?.stepId || task.taskContract?.writeBlockedReason)) {
              throw Error(task.taskContract?.writeBlockedReason ?? '缺少可追溯的活动任务步骤')
            }
            attempt = cycle.start(tool.name,input,!!tool.write,binding?.stepId,binding?.planVersion)
            delegated=true
            const result = await this.execution.run({cycle,attempt,tool:tool.name,write:!!tool.write,input},
              () => tool.handler(input))
            const receipt = result && typeof result === 'object' ? result as Record<string,unknown> : null
            const failure = tool.write && receipt?.approvalId && receipt.approvalId !== attempt.approvalId
              ? '回执与当前审批不匹配，请人工核对'
              : this.samplingMemory && tool.name === 'ops_ssh_metrics' && !memoryAnswer(result)
                ? '未取得有效内存采样' : acpToolFailure(tool.name, result)
            const unchanged = !!tool.write && !attempt.approvalId && unchangedTarget(tool.name,result)
            if (unchanged) cycle.finishUnchanged(attempt,tool.name)
            else cycle.finish(attempt,tool.name,!!tool.write,failure,
              tool.name === 'ops_release_batch' && failure ? batchIssue(result) : undefined)
            if (taskId) {
              agentTaskService.recordAcpToolResult(taskId, {
                ...attempt,
                tool: tool.name,
                write: unchanged ? false : tool.write,
                ...(tool.name.startsWith('ops_module_') && result && typeof result==='object' && 'action' in result &&
                  typeof result.action==='string' && /^[a-z]+\.[a-zA-Z]+$/.test(result.action) ? {moduleAction:result.action} : {}),
                artifactRef: !failure ? fileReceipt(tool.name,result) : undefined,
                ok: !failure,
                durationMs: Date.now() - startedAt,
                ...(failure ? { error: failure } : { summary: taskToolSummary(tool.name, result) })
              })
            }
            return result
          } catch (cause) {
            const msg = errorMessage(cause)
            const preApprovalBlocked =
              tool.write && !attempt?.approvalId
                ? isPreApprovalBlockedError(cause)
                  ? cause.preApprovalBlocked
                  : /治理策略禁用|已被本地策略禁用/.test(msg)
                    ? ('policy_denied' as const)
                    : undefined
                : undefined
            if (attempt) cycle.finish(attempt, tool.name, !!tool.write, msg, undefined, preApprovalBlocked)
            else cycle.blocked ||= preApprovalBlocked ? msg : '检查或权限校验未通过，请核对范围和任务记录'
            if(!delegated) await appendAiAudit({at:new Date(startedAt).toISOString(),source:'agent',tool:tool.name,
              sessionId:this.agentSessionId??undefined,taskId:taskId??undefined,status:'error',durationMs:Date.now()-startedAt,
              ...(tool.write && {approval:'denied'}),args:'{}',error:'执行前任务范围校验失败'})
            if (taskId) {
              agentTaskService.recordAcpToolResult(taskId, {
                ...attempt,
                tool: tool.name,
                write: tool.write,
                ok: false,
                durationMs: Date.now() - startedAt,
                error: msg,
                ...(preApprovalBlocked ? { preApprovalBlocked } : {})
              })
            }
            throw cause
          }
        }
      }))
      this.readMetrics = scopedTools.find(tool => tool.name === 'ops_ssh_metrics' && !tool.write)?.handler
      const mcp = await startMcpServer(scopedTools)
      this.mcp = mcp

      const launch = buildLaunchConfig(await readConfiguredProviderKeys(settings))
      const client = new AcpClient({
        binPath: launch.binPath,
        args: launch.args,
        cwd: launch.cwd,
        env: launch.env,
        onNotification: (method, params) => this.handleNotification(method, params),
        onRequest: (method, params) => this.handleRequest(method, params),
        // 已清理的旧连接退出时不再覆盖当前状态与失败原因
        onExit: (info) => {
          if (this.client === client) void this.handleExit(info)
        }
      })
      this.client = client
      // 任务卡片取消时同步中断对应的 Agent 会话；任务状态由任务服务收敛
      agentTaskService.setAcpCancelHandler((taskId) => {
        if (this.agentTaskId !== taskId || !this.client || !this.agentSessionId) return
        this.clearTask()
        try {
          this.client.notify('session/cancel', { sessionId: this.agentSessionId })
        } catch {
          // 连接已断开时无需追加错误
        }
      })

      const init = (await client.request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: 'ops-agent-desktop', version: app.getVersion() }
        },
        60_000
      )) as { agentCapabilities?: { promptCapabilities?: { image?: unknown } } } | null
      this.imageInput = init?.agentCapabilities?.promptCapabilities?.image === true

      const cwd = app.getPath('home')
      const agentMcp = [
        {
          type: 'http',
          name: 'ops',
          url: mcp.url,
          headers: [{ name: 'Authorization', value: `Bearer ${mcp.token}` }]
        }
      ]

      const saved = await readPersistedSessions()
      // 模型或提供商变化后不恢复旧会话：会话会记住创建时的模型与能力声明
      const canResume = saved?.cwd === cwd && saved?.modelKey === modelKey
      // 工具集变化后旧会话可能缓存了旧工具列表，直接新建 Agent 会话
      const canResumeAgent = canResume && saved?.agentToolsHash === agentToolsHash
      if (canResume && saved?.agentSessionId && !canResumeAgent) {
        console.info('AI Agent 工具集已变化，创建新的 Agent 会话以加载最新工具')
      }
      if (saved && !canResume) {
        console.info(`AI 模型已变化（${saved.modelKey ?? '未记录'} → ${modelKey}），创建新会话`)
      }

      // 恢复上次用量：仅会话被恢复的模式保留，新建会话的用量从空开始
      const persistedUsage = await readPersistedUsage()
      if (persistedUsage) {
        this.usage.hydrate({
          agent: canResumeAgent ? persistedUsage.agent : emptyUsageStats(),
          copilot: canResume ? persistedUsage.copilot : emptyUsageStats()
        })
      }

      let agentSessionId =
        canResumeAgent && saved?.agentSessionId
          ? await this.resumeSession(client, saved.agentSessionId, cwd, agentMcp, active)
          : null
      if (!agentSessionId) {
        agentSessionId = await this.newSession(client, cwd, agentMcp, 'Agent')
      }

      // Copilot 不挂载 MCP server：不连接服务器、不执行工具，只做知识问答
      let copilotSessionId =
        canResume && saved?.copilotSessionId
          ? await this.resumeSession(client, saved.copilotSessionId, cwd, [], active)
          : null
      if (!copilotSessionId) {
        copilotSessionId = await this.newSession(client, cwd, [], 'Copilot')
      }

      this.agentSessionId = agentSessionId
      this.copilotSessionId = copilotSessionId
      this.sessions.set(agentSessionId, 'agent')
      this.sessions.set(copilotSessionId, 'copilot')
      try {
        await writePersistedSessions({
          cwd,
          agentSessionId,
          copilotSessionId,
          agentToolsHash,
          modelKey
        })
      } catch (error) {
        console.error('AI 会话 ID 持久化失败', error instanceof Error ? error.message : error)
      }
      this.updateCurrent({
        state: 'ready',
        error: null,
        provider: active.providerId,
        model: active.modelId,
        imageInput: this.imageInput
      })
      await this.publishStatus()
      this.publishUsage()
      return { sessionId: agentSessionId, copilotSessionId }
    } catch (cause) {
      const stderr = this.client?.stderrTail(20) ?? ''
      let detail = stderr ? `${errorMessage(cause)}\n${stderr}` : errorMessage(cause)
      if (/ENOENT|not found/i.test(detail)) {
        detail += '\n未找到 Node.js 运行时：请安装 Node 24+，或设置 DSH_NODE_PATH 指向 node 可执行文件。'
      }
      this.stopping = true
      await this.cleanup()
      this.stopping = false
      this.updateCurrent({ state: 'error', error: detail, model: null })
      await this.publishStatus()
      throw new Error(detail)
    }
  }

  private async newSession(
    client: AcpClient,
    cwd: string,
    mcpServers: Array<Record<string, unknown>>,
    label: string
  ): Promise<string> {
    const session = await client.request<{ sessionId: string }>(
      'session/new',
      { cwd, mcpServers },
      60_000
    )
    if (!session?.sessionId) throw new Error(`AI 引擎未返回 ${label} 会话 ID`)
    return session.sessionId
  }

  /** 恢复失败或无法对齐模型时返回 null，由调用方新建会话。 */
  private async resumeSession(
    client: AcpClient,
    sessionId: string,
    cwd: string,
    mcpServers: Array<Record<string, unknown>>,
    desired: { providerId: string; modelId: string }
  ): Promise<string | null> {
    try {
      const resumed = await client.request<{ configOptions?: unknown }>(
        'session/resume',
        { sessionId, cwd, mcpServers },
        60_000
      )
      // 会话会记住创建时的模型；resume 不会应用 profile 的新模型。
      // 不对齐会导致 initialize 声明支持图像，而会话内请求仍走旧模型。
      const alignment = planModelAlignment(resumed?.configOptions, {
        provider: desired.providerId,
        model: desired.modelId
      })
      if (!alignment) {
        console.warn('AI 会话缺少模型配置选项，改为新建会话')
        return null
      }
      if (alignment.current !== alignment.desired) {
        await client.request(
          'session/set_config_option',
          { sessionId, configId: 'model', value: alignment.desired },
          30_000
        )
        console.info(`AI 会话模型已切换：${alignment.current} → ${alignment.desired}`)
      }
      return sessionId
    } catch (error) {
      console.warn('AI 会话恢复失败，改为新建会话', error instanceof Error ? error.message : error)
      return null
    }
  }

  /** 装配内容块并发送；只有图片相关失败才自动去掉图片重发一次。 */
  private dispatchAttachments(
    mode: AiMode,
    sessionId: string,
    text: string,
    attachmentTexts: string[],
    images: readonly PromptImage[]
  ): void {
    const built = buildPromptBlocks({ text, attachmentTexts, images: [...images], imageInput: this.imageInput })
    if (built.skippedImages > 0) {
      this.emit({
        type: 'notice',
        mode,
        sessionId,
        message: `当前模型未声明图像输入，已跳过 ${built.skippedImages} 张图片`
      })
    }

    const retry =
      images.length > 0 && this.imageInput
        ? buildPromptBlocks({ text, attachmentTexts, images: [...images], imageInput: false }).blocks
        : null

    this.dispatchPrompt(mode, sessionId, built.blocks, retry)
  }

  private clearTask() {
    this.taskController?.abort()
    for (const id of this.approvals.keys()) this.respondApproval({id,optionId:null})
    this.explaining = false
    this.samplingMemory = false
    this.rememberScope = undefined
    this.rememberSteps = undefined
    this.cycle = undefined
    this.taskController = undefined
    this.scope = new Set()
    this.task = undefined
  }

  /** 为一次 Agent 会话创建统一任务记录；失败时降级为无任务卡，不影响对话。 */
  private beginAgentTask(
    goal: string,
    role: AiExpertRole | undefined,
    targets: AgentTaskScope['targets'],
    incident: AgentTaskScope['incident'],
    learningRefs?:string[]
  ): void {
    try {
      if (this.agentTaskId) this.finishAgentTask('cancelled', '新的 Agent 任务已开始')
      const scope: AgentTaskScope = { targets, ...(incident ? { incident } : {}) }
      const modelRef =
        this.current.provider && this.current.model
          ? { providerId: this.current.provider, modelId: this.current.model }
          : null
      this.agentTaskId = agentTaskService.beginAcpTask({
        learningRefs,
        goal,
        scope,
        ...(role ? { role } : {}),
        modelRef
      })
      this.acpToolTitles.clear()
      this.acpHiddenToolCalls.clear()
    } catch (error) {
      console.warn('创建 Agent 任务记录失败', errorMessage(error))
      this.agentTaskId = null
    }
  }


  private finishAgentTask(status: 'succeeded' | 'failed' | 'cancelled', summary: string): void {
    const taskId = this.agentTaskId
    if (!taskId) return
    this.agentTaskId = null
    this.acpToolTitles.clear()
    this.acpHiddenToolCalls.clear()
    try {
      agentTaskService.finishAcpTask(
        taskId,
        status === 'failed' ? { status, error: summary } : { status, summary }
      )
    } catch (error) {
      console.warn('收口 Agent 任务记录失败', errorMessage(error))
    }
  }

  private dispatchPrompt(
    mode: AiMode,
    sessionId: string,
    blocks: readonly PromptContentBlock[],
    retryWithoutImages: readonly PromptContentBlock[] | null = null
  ): void {
    const client = this.client
    if (!client) throw new Error('AI 引擎尚未启动')
    if (this.inflight.has(sessionId)) {
      throw new Error('上一条消息仍在处理，请稍候或先停止')
    }

    const cycle = mode === 'agent' ? this.cycle : undefined
    const definition = mode === 'copilot' && this.definition?.sessionId === sessionId ? this.definition : undefined
    this.inflight.add(sessionId)
    void client
      .request<{ stopReason?: string }>('session/prompt', { sessionId, prompt: blocks }, cycle ? Math.max(1,cycle.remainingMs) : PROMPT_TIMEOUT_MS)
      .then(async (result) => {
        if (client !== this.client) return
        let stopReason = result?.stopReason ?? 'end_turn'
        if (definition && definition === this.definition) {
          this.definition = undefined
          if (stopReason !== 'cancelled') {
            const text = stopReason === 'end_turn' ? definitionAnswer(definition.body) : ''
            this.emit({type:'delta',mode,sessionId,text:text || '没能取得完整的解释，请重试。'})
          }
        }
        const held = this.explaining || cycle?.holdDraft
        const truncated = mode === 'agent' && held && stopReason === 'max_tokens'
        if (cycle === this.cycle && mode === 'agent' && held && !truncated &&
            stopReason !== 'end_turn' && stopReason !== 'cancelled') {
          this.emit({type:'delta',mode,sessionId,text:'答复提前中断，未交付不完整的操作指引。'})
        }
        if (cycle && cycle === this.cycle && (stopReason === 'end_turn' || truncated)) {
          const correction = cycle.correction()
          if (correction) cycle.body = correction
          const {retry,stop} = cycle.review(truncated)
          if (!retry) {
            const text = this.explaining && isDefinition(cycle.goal) ? definitionAnswer(cycle.body)
              : this.explaining && isConceptQuestion(cycle.goal) ? conciseExplanation(cycle.body,cycle.goal) : cycle.body
            const answer = text.trim()
            if (!stop && answer && this.rememberScope && answer.length <= 12000) {
              this.delivered = {sessionId,scope:this.rememberScope,question:cycle.goal,answer:maskSensitive(answer),steps:this.rememberSteps}
            }
            if (correction || held) {
              const hide = stop && held && !correction && (truncated || stop.includes('未通过验收') ||
                !/请(?:确认|提供|指定|补充)|缺少|未执行|请先/.test(answer))
              this.emit({type:'revision',mode:'agent',sessionId,text:hide ? '' : answer || '本轮没有收到有效答复。'})
            }
          }
          if (this.agentTaskId) agentTaskService.updateAcpBudget(this.agentTaskId,cycle.budget)
          if (retry) {
            const summary = '第 ' + cycle.budget.usedReplans + ' 次修订。' + retry
            if (this.agentTaskId) agentTaskService.recordAcpThought(this.agentTaskId,summary)
            this.usage.noteRequest(mode)
            this.emit({type:'notice',mode,sessionId,message:summary})
            await new Promise(resolve => setTimeout(resolve,250 * cycle.budget.usedReplans))
            if (cycle === this.cycle && this.task && client === this.client) {
              if (cycle.timedOut) throw Error('任务超时，已停止复验')
              await validateTaskScope(this.task)
              if (cycle === this.cycle && client === this.client) {
                this.inflight.delete(sessionId)
                this.emit({type:'revision',mode:'agent',sessionId,text:''})
                this.dispatchPrompt('agent',sessionId,[{type:'text',text:summary +
                  '。请诊断并修订上一轮，保留原目标和已取得的证据，只复验上述失败项。禁止写操作、改变验收条件或声称未验证的结果成功。给出完整修订版。'}])
                return
              }
            }
            stopReason = 'cancelled'
          }
          if (stop) {
            const label = stop.includes('已退回修改') ? '仅供审核' : '验收未通过'
            this.emit({type:'delta',mode,sessionId,text:'\n\n**' + label + '** ' + stop})
            this.finishAgentTask('failed',stop)
            stopReason = 'failed'
          }
        }
        if (client !== this.client) return
        this.inflight.delete(sessionId)
        if (mode === 'agent') {
          this.clearTask()
          if (stopReason === 'cancelled') this.finishAgentTask('cancelled', 'Agent 会话已取消')
          else if (stopReason === 'end_turn') this.finishAgentTask('succeeded', 'Agent 会话已完成')
          else this.finishAgentTask('failed', 'Agent 会话提前停止，请核对未完成的操作')
        }
        this.usage.noteRequest(mode)
        this.emit({ type: 'done', mode, sessionId, stopReason })
        this.publishUsage()
      })
      .catch((cause) => {
        if (client !== this.client) return
        if (definition && definition === this.definition) this.definition = undefined
        const message = errorMessage(cause)

        // 图片已发出但被拒绝：去掉图片重发一次，并把能力降级，避免下次再撞
        if ((!cycle || (cycle === this.cycle && !cycle.budget.usedToolCalls)) && retryWithoutImages && shouldRetryWithoutImages(message, 1)) {
          this.inflight.delete(sessionId)
          this.imageInput = false
          this.updateCurrent({ imageInput: false })
          void this.publishStatus()
          this.emit({
            type: 'notice',
            mode,
            sessionId,
            message: `图片未被接受（${message.slice(0, 80)}），已按纯文本继续`
          })
          try {
            this.dispatchPrompt(mode, sessionId, retryWithoutImages)
          } catch (retryError) {
            if (mode === 'agent') this.clearTask()
            this.emit({ type: 'error', mode, sessionId, message: errorMessage(retryError) })
          }
          return
        }

        this.inflight.delete(sessionId)
        if (mode === 'agent') {
          this.clearTask()
          this.finishAgentTask('failed', message)
        }
        this.emit({ type: 'error', mode, sessionId, message })
      }).finally(() => this.reloadIfIdle())
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== 'session/update') return
    const payload = params as { sessionId?: unknown; update?: unknown }
    if (typeof payload.sessionId !== 'string') return
    if (!payload.update || typeof payload.update !== 'object') return

    const update = payload.update as Record<string, unknown>
    const kind = update.sessionUpdate

    // 后台分析会话只收集文本，不进入界面事件流
    const analysis = this.analyses.get(payload.sessionId)
    if (analysis) {
      if (kind === 'agent_message_chunk') {
        const text = contentText(update.content)
        if (text) analysis.chunks.push(text)
      }
      return
    }

    const mode = this.sessions.get(payload.sessionId)
    if (!mode) return

    if (kind === 'usage_update') {
      this.usage.sample(mode, update.used, update.size)
      this.publishUsage()
      return
    }

    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const text = contentText(update.content)
      if (!text) return
      if (kind === 'agent_thought_chunk') return
      if (mode === 'copilot' && this.definition?.sessionId === payload.sessionId) {
        this.definition.body += text
        return
      }
      if (mode === 'agent' && this.cycle) {
        this.cycle.body += text
        if (this.explaining || this.cycle.holdDraft) return
      }
      this.emit({
        type: 'delta',
        mode,
        sessionId: payload.sessionId,
        text
      })
      return
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      if (this.explaining && mode === 'agent') return
      const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : ''
      // 隐藏的内部待办工具及其完成回执不进入用户可见工具列表
      if (toolCallId && this.acpHiddenToolCalls.has(toolCallId)) return
      const incomingTitle = typeof update.title === 'string' && update.title.trim() ? update.title.trim() : ''
      const toolKind = typeof update.kind === 'string' && update.kind && update.kind !== 'other' ? update.kind : ''
      const title =
        incomingTitle ||
        (toolCallId ? this.acpToolTitles.get(toolCallId) : undefined) ||
        toolKind ||
        '工具调用'
      const todoItems = kind === 'tool_call' ? extractTodoItems(update.rawInput) : null
      if (kind === 'tool_call' && (isTodoWriteTool(title) || todoItems)) {
        if (toolCallId) this.acpHiddenToolCalls.add(toolCallId)
        if (mode === 'agent' && this.agentTaskId && todoItems) {
          agentTaskService.syncAcpTodos(this.agentTaskId, todoItems)
        }
        return
      }
      const status = typeof update.status === 'string' ? update.status : ''
      this.usage.noteToolCall(mode, toolCallId)
      this.emit({
        type: 'tool',
        mode,
        sessionId: payload.sessionId,
        toolCallId,
        title,
        status
      })
      if (mode === 'agent' && this.agentTaskId) {
        const key = toolCallId || title
        if (this.acpToolTitles.get(key) === undefined) {
          this.acpToolTitles.set(key, title)
          agentTaskService.recordAcpToolCall(this.agentTaskId, {
            ...(toolCallId ? { toolCallId } : {}),
            title
          })
        }
      } else if (toolCallId && incomingTitle && !this.acpToolTitles.has(toolCallId)) {
        this.acpToolTitles.set(toolCallId, incomingTitle)
      }
    }
  }

  private async handleRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== 'session/request_permission') {
      throw new Error(`不支持的 ACP 请求：${method}`)
    }

    const payload = params as {
      sessionId?: unknown
      toolCall?: Record<string, unknown>
      options?: unknown
    }
    const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : ''
    // 分析会话没有工具，任何权限请求一律拒绝
    if (this.analyses.has(sessionId)) {
      return { outcome: { outcome: 'cancelled' } }
    }
    if (!sessionId || this.sessions.get(sessionId) !== 'agent' || this.agentSessionId !== sessionId ||
        this.explaining || !this.task || !this.cycle || !this.client) return {outcome:{outcome:'cancelled'}}
    const toolCall = payload.toolCall ?? {}
    const kind = typeof toolCall.kind === 'string' ? toolCall.kind : ''
    const name = typeof toolCall.name === 'string' ? toolCall.name : ''
    const title = typeof toolCall.title === 'string' && toolCall.title ? toolCall.title : '变更操作'

    const options: AiApprovalOption[] = Array.isArray(payload.options)
      ? payload.options
          .filter(
            (item): item is PermissionOptionInfo =>
              Boolean(item) &&
              typeof item === 'object' &&
              typeof (item as PermissionOptionInfo).optionId === 'string' &&
              typeof (item as PermissionOptionInfo).kind === 'string'
          )
          .filter((item) => APPROVAL_KINDS.has(item.kind as AiApprovalOptionKind))
          .map((item) => ({
            optionId: item.optionId,
            name: typeof item.name === 'string' ? item.name : item.optionId,
            kind: item.kind as AiApprovalOptionKind
          }))
      : []

    const decision = decidePermission({ kind, name, title })
    // Native ACP edits have no scoped preview or matching MCP receipt.
    // Only the managed tool path below may request a write.
    const optionId = pickPermissionOption(options, decision === 'ask' ? 'deny' : decision)

    void appendAiAudit({
      at: new Date().toISOString(),
      source: 'agent',
      tool: 'approval',
      sessionId,
      status: optionId && decision === 'allow' ? 'ok' : 'error',
      durationMs: 0,
      args: summarizeAuditArgs({ title, kind, decision, optionId })
    })

    if (!optionId) return { outcome: { outcome: 'cancelled' } }
    return { outcome: { outcome: 'selected', optionId } }
  }

  /**
   * 写工具审批：无窗口、无 ACP 客户端或会话失效时立即拒绝。
   * 超时由 askApproval 统一按 60s 拒绝处理。
   */
  private async requestAgentApproval(input: AgentApprovalInput): Promise<boolean> {
    if (!this.client || !this.owner || this.owner.isDestroyed() || !this.agentSessionId) return false

    const task=this.task
    const context = this.execution.getStore()
    const taskId = this.agentTaskId
    if (!task || !taskId || !context?.write || context.cycle !== this.cycle || context.attempt.approvalId ||
        context.cycle.writeBlock || task.taskContract?.writeBlockedReason || this.approvals.size) return false
    const binding = agentTaskService.acpBinding(taskId)
    if (!binding || binding.stepId !== context.attempt.stepId || binding.planVersion !== context.attempt.planVersion) return false
    const digest = () => createHash('sha256').update(JSON.stringify([binding,task.taskScope,context.tool,context.input,input])).digest('hex')
    const snapshot = digest()
    const policy = await this.getPolicy()
    if (isWriteToolDenied(policy,context.tool) || findDeniedWriteTools(policy, context.tool, context.input).length > 0) return false
    if (!isApprovalPreviewValid(input, context.input.planHash)) return false
    const resolvedPlanHash =
      isSha256Hex(context.input.planHash)
        ? context.input.planHash
        : isSha256Hex(input.planHash)
          ? input.planHash
          : isSha256Hex(input.preview?.planHash)
            ? input.preview.planHash
            : snapshot
    let env: Environment | undefined
    let target = ''
    if (input.connectionId) {
      try {
        const items = await readConnections()
        const item = items.find((item) => item.id === input.connectionId)
        if (!item || !this.scope.has(item.id)) return false
        env = item.env
        target = item.name + ' (' + item.id + ')'
      } catch {
        env = undefined
      }
    }

    if(this.task!==task || (input.connectionId && !env)) return false
    const kind = input.kind ?? 'edit'
    if (!input.connectionId && input.moduleApproval && this.task?.taskScope?.moduleAdmin) env = input.deploymentEnv
    if (input.deploymentApprovalId && (!env || env !== input.deploymentEnv)) return false
    const optionId = await this.askApproval('agent', this.agentSessionId, {
      deploymentApprovalId: input.deploymentApprovalId,
      title: input.title,
      kind,
      detail: [target,input.detail].filter(Boolean).join('\n'),
      planHash: resolvedPlanHash,
      preview: input.preview,
      stepId: binding.stepId,
      risk: input.highRisk ? 'high' : classifyApprovalRisk({ kind, name: input.title }, env),
      env,
      requiresProdConfirm: env === 'prod' || !!input.highRisk,
      options: [
        { optionId: 'allow_once', name: '允许执行', kind: 'allow_once' },
        { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }
      ]
    })
    if(optionId!=='allow_once' || this.task!==task || this.taskController?.signal.aborted) return false
    await validateTaskScope(task)
    const current = agentTaskService.acpBinding(taskId)
    return this.task === task && !this.taskController?.signal.aborted && !!this.owner && !this.owner.isDestroyed() &&
      !context.cycle.writeBlock && !isWriteToolDenied(this.policy,context.tool) &&
      current?.planHash === binding.planHash && current.planVersion === binding.planVersion &&
      current.stepId === binding.stepId && digest() === snapshot
  }

  private askApproval(
    mode: AiMode,
    sessionId: string,
    input: {
      deploymentApprovalId?: string
      planHash: string
      preview?: ChangePreviewSummary
      stepId?: string
      title: string
      kind: string
      options: AiApprovalOption[]
      detail?: string
      risk: AiApprovalRisk
      env?: Environment
      requiresProdConfirm?: boolean
    }
  ): Promise<string | null> {
    const owner = this.owner
    const context = this.execution.getStore()
    if (!owner || owner.isDestroyed() || !context || context.cycle !== this.cycle ||
        this.approvals.size || this.cycle.writeBlock || context.attempt.approvalId) return Promise.resolve(null)
    const id = input.deploymentApprovalId ?? randomUUID()
    context.attempt.approvalId = id
    const expiresAt = Date.now() + 60_000
    input = {...input, title:maskSensitive(input.title), detail:maskSensitive(input.detail ?? '')}
    const request: AiApprovalRequest = {
      id, expiresAt, planHash:input.planHash, taskId:this.agentTaskId ?? undefined, stepId:input.stepId,
      title: input.title,
      kind: input.kind,
      options: input.options,
      risk: input.risk,
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.env ? { env: input.env } : {}),
      ...(input.requiresProdConfirm ? { requiresProdConfirm: true } : {}),
      ...(input.preview ? { preview: input.preview } : {})
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!this.approvals.has(id)) return
        this.respondApproval({id,optionId:null})
        this.emit({
          type: 'delta',
          mode,
          sessionId,
          text: `\n[审批超时，已拒绝：${input.title}]`
        })
      }, 60_000)

      this.approvals.set(id, {
        owner, expiresAt, resolve,
        timer,
        optionIds: new Set(input.options.map((option) => option.optionId)),
        request: input.deploymentApprovalId ? { ...request, detail: undefined } : request
      })
      if (mode === 'agent' && this.agentTaskId) {
        this.approvalTasks.set(id, this.agentTaskId)
        const recorded = agentTaskService.recordAcpApproval(this.agentTaskId, {
          approvalId: id,
          actionHash: input.planHash,
          previewHash: input.preview?.previewHash,
          title: input.title,
          status: 'requested',
          risk: input.risk,
          ...(input.env ? { env: input.env } : {}),
          ...(input.requiresProdConfirm ? { requiresProdConfirm: true } : {}),
          ...(input.detail && !input.deploymentApprovalId ? { detail: input.detail } : {})
        })
        if (!recorded) {
          this.respondApproval({id,optionId:null})
          return
        }
      }
      try {
        this.emit({ type: 'approval', mode, sessionId, request })
      } catch {
        this.respondApproval({id,optionId:null})
      }
    })
  }

  /** 本次引擎启动以来的上下文与调用统计；不落盘。 */
  async getUsage(): Promise<AiUsageSummary> {
    return this.usage.snapshot()
  }

  /** 连接记忆摘要；连接已删除时名称回退为 ID 片段。 */
  async getMemory(): Promise<AiMemorySummary> {
    const entries = await listConnectionMemories()
    let connections: Awaited<ReturnType<typeof readConnections>> = []
    try {
      connections = await readConnections()
    } catch {
      connections = []
    }
    const map = new Map(
      connections.map((item) => [
        item.id,
        { name: item.name, type: item.type, env: item.env }
      ])
    )
    const items = entries.map((entry) => toMemoryEntry(entry, map.get(entry.connectionId)))
    const updatedAt = entries.reduce<string | null>(
      (latest, entry) =>
        latest === null || entry.lastUsedAt > latest ? entry.lastUsedAt : latest,
      null
    )
    return { entries: items, total: items.length, updatedAt }
  }

  async clearMemory(): Promise<{ cleared: number }> {
    const cleared = await clearConnectionMemories()
    if (cleared > 0) {
      void appendAiAudit({
        at: new Date().toISOString(),
        source: 'user',
        tool: 'memory:clear',
        status: 'ok',
        durationMs: 0,
        args: summarizeAuditArgs({ cleared })
      })
    }
    return { cleared }
  }

  async getPolicy(): Promise<AiGovernancePolicy> {
    await this.loadPolicy()
    return {
      deniedWriteTools: [...this.policy.deniedWriteTools],
      requireProdConfirm: this.policy.requireProdConfirm,
      subagentEnabled: this.policy.subagentEnabled
    }
  }

  async setPolicy(input: AiPolicyInput): Promise<AiGovernancePolicy> {
    const next = normalizePolicy(input)
    await writeGovernancePolicy(next)
    this.policy = next
    this.policyLoaded = true
    void appendAiAudit({
      at: new Date().toISOString(),
      source: 'user',
      tool: 'policy:update',
      status: 'ok',
      durationMs: 0,
      args: summarizeAuditArgs({
        deniedWriteTools: next.deniedWriteTools,
        requireProdConfirm: next.requireProdConfirm,
        subagentEnabled: next.subagentEnabled
      })
    })
    return {
      deniedWriteTools: [...next.deniedWriteTools],
      requireProdConfirm: next.requireProdConfirm,
      subagentEnabled: next.subagentEnabled
    }
  }

  private async loadPolicy(): Promise<void> {
    if (this.policyLoaded) return
    this.policy = await readGovernancePolicy()
    this.policyLoaded = true
  }

  private async handleExit(info: AcpExitInfo): Promise<void> {
    if (this.stopping) return
    await this.cleanup()
    const detail = info.stderr
      ? `AI 引擎已退出（code=${info.code ?? 'null'}）\n${info.stderr}`
      : `AI 引擎已退出（code=${info.code ?? 'null'}）`
    this.updateCurrent({ state: 'error', error: detail, model: null })
    await this.publishStatus()
    this.emit({ type: 'error', sessionId: null, message: detail })
  }

  private async cleanup(): Promise<void> {
    this.clearTask()
    this.finishAgentTask('failed', 'AI 引擎已停止')
    this.usage.reset()

    const client = this.client
    this.client = null
    this.agentSessionId = null
    this.copilotSessionId = null
    this.sessions.clear()
    this.inflight.clear()
    this.analyses.clear()
    if (client) await client.dispose()

    const mcp = this.mcp
    this.readMetrics = undefined
    this.localTurn = undefined
    this.delivered = undefined
    this.definition = undefined
    this.lastComparison = undefined
    this.intendedHost = undefined
    this.mcp = null
    if (mcp) await mcp.close()
  }

  private updateCurrent(patch: Partial<AiStatus>): void {
    this.current = { ...this.current, ...patch }
  }

  private async publishStatus(): Promise<void> {
    this.emit({ type: 'status', status: await this.getStatus() })
  }

  /** 广播用量并写入磁盘，重启后恢复的会话仍显示上次占用。 */
  private publishUsage(): void {
    const usage = this.usage.snapshot()
    this.emit({ type: 'usage', usage })
    void writePersistedUsage(usage).catch(() => {
      // 持久化失败不影响对话
    })
  }

  private emit(event: AiEvent): void {
    if (!this.owner || this.owner.isDestroyed()) return
    this.owner.send('ai:event', event)
  }
}

export const aiEngine = new AiEngine()
