import { createHash, randomUUID } from 'node:crypto'
import { app, BrowserWindow, type WebContents } from 'electron'
import type {
  AiApprovalInput,
  AiApprovalOption,
  AiApprovalOptionKind,
  AiApprovalRequest,
  AiApprovalRisk,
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
import { normalizePolicy, isWriteToolDenied } from './governance.model'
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
import { validateTaskScope, type ScopeRequest } from './task-scope'
import { planModelAlignment } from './session-model'
import { readPersistedSessions, writePersistedSessions } from './session-store'
import { AiUsageTracker, emptyUsageStats } from './usage.model'
import { clearPersistedUsage, readPersistedUsage, writePersistedUsage } from './usage.store'

const PROTOCOL_VERSION = 1
const PROMPT_TIMEOUT_MS = 30 * 60 * 1000
const APPROVAL_KINDS = new Set<AiApprovalOptionKind>([
  'allow_once',
  'allow_always',
  'reject_once',
  'reject_always'
])

function contentText(content: unknown): string {
  if (!content || typeof content !== 'object') return ''
  const block = content as { type?: unknown; text?: unknown }
  return block.type === 'text' && typeof block.text === 'string' ? block.text : ''
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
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
  private inflight = new Set<string>()
  /** 后台分析会话：无 MCP 工具、无审批，只收集文本。 */
  private analyses = new Map<string, { chunks: string[] }>()
  private approvals = new Map<
    string,
    {
      resolve: (optionId: string | null) => void
      timer: NodeJS.Timeout
      optionIds: Set<string>
      request: AiApprovalRequest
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

  async prompt(input: AiPromptInput): Promise<{ accepted: true }> {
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
    const prompt = await this.buildAgentPrompt(
      composeRolePrompt(input.role, text) + '\n\n' + notice + '\n\n' + taskContract.promptBlock,
      scope
    )
    // 等待记忆读取期间可能有新请求，重新检查避免覆盖作用域
    if (this.inflight.has(sessionId)) {
      throw new Error('上一条消息仍在处理，请稍候或先停止')
    }
    if (this.agentSessionId !== sessionId) throw new Error('会话已切换，请重新发送')
    this.scope = scope
    this.task = {
      scopeConnectionIds:[...scope],
      taskScope:{targets,incident:input.taskScope?.incident},
      taskContract
    }
    try {
      this.dispatchAttachments('agent', sessionId, prompt, resolved.textBlocks.map((item) => item.text), resolved.images)
    } catch (error) {
      this.clearTask()
      throw error
    }
    return { accepted: true }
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

    const memoryBlock = await this.buildCopilotMemoryBlock(input.context?.connectionId)
    // 不连接服务器、不调用工具：把本地知识库检索结果直接拼进提示词，供模型引用作答
    const knowledgeBlock = await copilotKnowledge(text,input.context?.connectionId)
    const prompt = await buildCopilotPrompt({ ...input, text }, memoryBlock, knowledgeBlock)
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
    if (this.agentSessionId === input.sessionId) this.clearTask()
    this.client.notify('session/cancel', { sessionId: input.sessionId })
  }

  /** 界面审批结果；null 表示拒绝。 */
  respondApproval(input: AiApprovalInput): void {
    const pending = this.approvals.get(input.id)
    if (!pending) throw new Error('审批请求不存在或已过期')
    if (input.optionId !== null && !pending.optionIds.has(input.optionId)) {
      throw new Error('无效的审批选项')
    }

    // 生产确认在主进程校验；未确认时保持请求挂起，由用户重新确认或超时拒绝
    if (input.optionId !== null && pending.request.requiresProdConfirm === true) {
      const option = pending.request.options.find((item) => item.optionId === input.optionId)
      const allowed =
        option?.kind === 'allow_once' || option?.kind === 'allow_always' || false
      if (allowed && input.confirmedProd !== true) {
        throw new Error('该操作作用于生产连接，请勾选生产确认后再允许')
      }
    }

    clearTimeout(pending.timer)
    this.approvals.delete(input.id)
    pending.resolve(input.optionId)
  }

  /** 停止子进程与 MCP server；退出应用与切换 Key 时调用。 */
  async stop(): Promise<void> {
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
        audit: (entry) =>
          appendAiAudit({ ...entry, sessionId: this.agentSessionId ?? undefined }),
        requestApproval: (request) => this.requestAgentApproval(request),
        publishWorkspace: (action) =>
          this.emit({
            type: 'workspace',
            mode: 'agent',
            sessionId: this.agentSessionId ?? '',
            action
          }),
        getPolicy: () => this.policy,
        taskWriteBlock: () => this.task?.taskContract?.writeBlockedReason ?? null,
        remember: (input) => {
          void upsertConnectionMemory(input)
        }
      })
      // Copilot 不挂载任何 MCP server：不需要连接服务器，只依据知识库与通用运维知识作答
      // 子代理开关会改变 dsh 内置工具集，需参与指纹以触发新会话
      const agentToolsHash = `${toolsFingerprint(tools)}-sa${
        this.policy.subagentEnabled ? '1' : '0'
      }`
      const mcp = await startMcpServer(tools.map(tool => ({
        ...tool,
        handler: async (input: Record<string,unknown>) => {
          const task = this.task
          if (!task) throw new Error('当前没有活动的 Agent 任务')
          await validateTaskScope(task)
          if (this.task !== task) throw new Error('任务已切换，请重新确认范围')
          return tool.handler(input)
        }
      })))
      this.mcp = mcp

      const launch = buildLaunchConfig(await readConfiguredProviderKeys(settings))
      const client = new AcpClient({
        binPath: launch.binPath,
        args: launch.args,
        cwd: launch.cwd,
        env: launch.env,
        onNotification: (method, params) => this.handleNotification(method, params),
        onRequest: (method, params) => this.handleRequest(method, params),
        onExit: (info) => void this.handleExit(info)
      })
      this.client = client

      const init = (await client.request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: 'ops-agent-desktop', version: app.getVersion() }
        },
        15_000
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
    this.scope = new Set()
    this.task = undefined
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

    this.inflight.add(sessionId)
    void client
      .request<{ stopReason?: string }>('session/prompt', { sessionId, prompt: blocks }, PROMPT_TIMEOUT_MS)
      .then((result) => {
        this.inflight.delete(sessionId)
        if (mode === 'agent') this.clearTask()
        this.usage.noteRequest(mode)
        this.emit({ type: 'done', mode, sessionId, stopReason: result?.stopReason ?? 'end_turn' })
        this.publishUsage()
      })
      .catch((cause) => {
        const message = errorMessage(cause)

        // 图片已发出但被拒绝：去掉图片重发一次，并把能力降级，避免下次再撞
        if (retryWithoutImages && shouldRetryWithoutImages(message, 1)) {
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
        if (mode === 'agent') this.clearTask()
        this.emit({ type: 'error', mode, sessionId, message })
      })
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
      this.emit({
        type: kind === 'agent_message_chunk' ? 'delta' : 'thought',
        mode,
        sessionId: payload.sessionId,
        text
      })
      return
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : ''
      const title =
        typeof update.title === 'string' && update.title
          ? update.title
          : typeof update.kind === 'string'
            ? update.kind
            : '工具调用'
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
    const mode = (sessionId && this.sessions.get(sessionId)) || 'agent'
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
    let optionId: string | null

    if (decision === 'ask') {
      optionId = await this.askApproval(mode, sessionId, {
        title,
        kind,
        options,
        risk: classifyApprovalRisk({ kind, name, title })
      })
    } else {
      optionId = pickPermissionOption(options, decision)
    }

    void appendAiAudit({
      at: new Date().toISOString(),
      source: 'agent',
      tool: 'approval',
      sessionId,
      status: optionId ? 'ok' : 'error',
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

    const policy = await this.getPolicy()
    let env: Environment | undefined
    if (input.connectionId) {
      try {
        const items = await readConnections()
        env = items.find((item) => item.id === input.connectionId)?.env
      } catch {
        env = undefined
      }
    }

    const kind = input.kind ?? 'edit'
    const optionId = await this.askApproval('agent', this.agentSessionId, {
      title: input.title,
      kind,
      detail: input.detail,
      risk: classifyApprovalRisk({ kind, name: input.title }, env),
      env,
      requiresProdConfirm: env === 'prod' && policy.requireProdConfirm,
      options: [
        { optionId: 'allow_once', name: '允许执行', kind: 'allow_once' },
        { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }
      ]
    })
    return optionId === 'allow_once'
  }

  private askApproval(
    mode: AiMode,
    sessionId: string,
    input: {
      title: string
      kind: string
      options: AiApprovalOption[]
      detail?: string
      risk: AiApprovalRisk
      env?: Environment
      requiresProdConfirm?: boolean
    }
  ): Promise<string | null> {
    const id = randomUUID()
    const request: AiApprovalRequest = {
      id,
      title: input.title,
      kind: input.kind,
      options: input.options,
      risk: input.risk,
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.env ? { env: input.env } : {}),
      ...(input.requiresProdConfirm ? { requiresProdConfirm: true } : {})
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.approvals.delete(id)
        resolve(null)
        this.emit({
          type: 'delta',
          mode,
          sessionId,
          text: `\n[审批超时，已拒绝：${input.title}]`
        })
      }, 60_000)

      this.approvals.set(id, {
        resolve,
        timer,
        optionIds: new Set(input.options.map((option) => option.optionId)),
        request
      })
      this.emit({ type: 'approval', mode, sessionId, request })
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
    for (const pending of this.approvals.values()) {
      clearTimeout(pending.timer)
      pending.resolve(null)
    }
    this.approvals.clear()
    this.clearTask()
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
