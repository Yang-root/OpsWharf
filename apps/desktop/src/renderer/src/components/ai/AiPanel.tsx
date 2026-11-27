import { useEffect, useRef, useState } from 'react'
import { Download, KeyRound, Send, Sparkles, Square, Wrench } from 'lucide-react'
import { useAiStore } from '../../stores/ai.store'
import { useLayoutStore, type AiMode } from '../../stores/layout.store'
import { useWorkspaceStore } from '../../stores/workspace.store'
import { diffLines } from '../../lib/sql-suggestion'

const MODES: { id: AiMode; label: string }[] = [
  { id: 'copilot', label: 'Copilot' },
  { id: 'agent', label: 'Agent' }
]

const HINT: Record<AiMode, { title: string; body: string }> = {
  copilot: {
    title: '生成与解释',
    body: '结合当前 SQL 工作区生成建议，以 diff 预览；应用只写入编辑器，由你确认后执行。'
  },
  agent: {
    title: '自主排障',
    body: '描述目标，Agent 会用只读工具排查并给出证据链；变更操作需审批。'
  }
}

const PLACEHOLDER: Record<AiMode, string> = {
  copilot: '描述你想要的查询，Enter 发送',
  agent: '描述排查目标，Enter 发送'
}

export function AiPanel() {
  const aiMode = useLayoutStore((s) => s.aiMode)
  const setAiMode = useLayoutStore((s) => s.setAiMode)
  const hint = HINT[aiMode]

  const status = useAiStore((s) => s.status)
  const messages = useAiStore((s) => s.messages[aiMode])
  const streaming = useAiStore((s) => s.streaming[aiMode])
  const starting = useAiStore((s) => s.starting)
  const error = useAiStore((s) => s.error)
  const init = useAiStore((s) => s.init)
  const setApiKey = useAiStore((s) => s.setApiKey)
  const send = useAiStore((s) => s.send)
  const cancel = useAiStore((s) => s.cancel)
  const start = useAiStore((s) => s.start)
  const approval = useAiStore((s) => s.approval)
  const respondApproval = useAiStore((s) => s.respondApproval)
  const dismissSuggestion = useAiStore((s) => s.dismissSuggestion)

  const tabs = useWorkspaceStore((s) => s.tabs)
  const activeId = useWorkspaceStore((s) => s.activeId)
  const updateSql = useWorkspaceStore((s) => s.updateSql)
  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null
  const activeSqlTab = activeTab?.kind === 'sql' ? activeTab : null

  const [draft, setDraft] = useState('')
  const [apiKey, setApiKeyInput] = useState('')
  const [auditNotice, setAuditNotice] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const exportAudit = async (): Promise<void> => {
    setAuditNotice(null)
    try {
      const result = await window.api.ai.exportAudit()
      setAuditNotice(result.saved ? `已导出审计：${result.path}` : '已取消导出')
    } catch (error) {
      setAuditNotice(error instanceof Error ? error.message : '导出审计失败')
    }
  }

  useEffect(() => {
    void init()
  }, [init])

  useEffect(() => {
    const node = listRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [messages, streaming])

  const submit = (): void => {
    if (!draft.trim() || streaming) return
    const text = draft
    setDraft('')
    const context =
      aiMode === 'copilot' && activeSqlTab
        ? {
            connectionId: activeSqlTab.connectionId,
            sql: activeSqlTab.sql,
            selection: activeSqlTab.selection || undefined,
            error: activeSqlTab.error ?? undefined
          }
        : undefined

    // Agent 默认只允许当前 Tab 的连接；没有打开工作区时显式使用全部连接
    void send(aiMode, text, {
      context,
      scopeConnectionIds:
        aiMode === 'agent' && activeTab ? [activeTab.connectionId] : undefined
    })
  }

  const configured = status?.configured === true
  const ready = status?.state === 'ready'

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-3">
        <span className="text-[11px] font-medium tracking-wide text-muted">AI 助手</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void exportAudit()}
            title="导出审计日志"
            className="grid h-6 w-6 place-items-center rounded border border-line text-muted transition-colors hover:border-brand/40 hover:text-ink"
          >
            <Download size={12} />
          </button>
          <div className="flex rounded-md border border-line bg-canvas p-0.5">
            {MODES.map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setAiMode(mode.id)}
                className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                  aiMode === mode.id ? 'bg-brand/15 text-brand' : 'text-muted hover:text-ink'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {auditNotice && (
        <p className="shrink-0 truncate border-b border-line px-3 py-1 text-[10px] text-muted">
          {auditNotice}
        </p>
      )}

      {!configured ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-5">
          <div className="w-full max-w-[280px] text-center">
            <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-xl border border-line bg-panel-soft text-brand">
              <KeyRound size={18} />
            </div>
            <p className="text-[13px] text-ink">配置 DeepSeek API Key</p>
            <p className="mt-1 text-[12px] leading-5 text-muted">
              Key 经系统加密保存在本机，仅用于启动 AI 引擎。
            </p>
            <form
              className="mt-3 flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                if (apiKey.trim()) void setApiKey(apiKey)
              }}
            >
              <input
                type="password"
                value={apiKey}
                onChange={(event) => setApiKeyInput(event.target.value)}
                placeholder="sk-..."
                className="rounded-md border border-line bg-canvas px-2 py-1.5 text-[12px] text-ink placeholder:text-muted/60 focus:border-brand/50 focus:outline-none"
              />
              <button
                type="submit"
                disabled={starting || !apiKey.trim()}
                className="rounded-md bg-brand/15 px-2 py-1.5 text-[12px] text-brand transition-colors hover:bg-brand/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {starting ? '启动中…' : '保存并启动'}
              </button>
            </form>
            {error ? <p className="mt-2 text-[11px] leading-4 text-red-400">{error}</p> : null}
          </div>
        </div>
      ) : (
        <>
          <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
            {messages.length === 0 ? (
              <div className="flex h-full items-center justify-center">
                <div className="text-center">
                  <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-xl border border-line bg-panel-soft text-brand">
                    <Sparkles size={18} />
                  </div>
                  <p className="text-[13px] text-ink">{hint.title}</p>
                  <p className="mt-1 max-w-[240px] text-[12px] leading-5 text-muted">{hint.body}</p>
                  {aiMode === 'copilot' ? (
                    <p className="mt-2 text-[10px] text-muted/70">
                      {activeSqlTab ? `当前上下文：${activeSqlTab.title}` : '未关联 SQL 工作区'}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : (
              messages.map((message) => {
                const targetTab =
                  activeSqlTab && message.connectionId === activeSqlTab.connectionId
                    ? activeSqlTab
                    : null
                const diff =
                  message.suggestion && targetTab
                    ? diffLines(targetTab.sql, message.suggestion.sql)
                    : []

                return (
                  <div
                    key={message.id}
                    className={message.role === 'user' ? 'flex justify-end' : 'flex justify-start'}
                  >
                    <div
                      className={`max-w-[92%] rounded-lg px-2.5 py-2 text-[12px] leading-5 ${
                        message.role === 'user'
                          ? 'bg-brand/15 text-ink'
                          : 'border border-line bg-panel-soft text-ink'
                      }`}
                    >
                      {message.thought ? (
                        <p className="mb-1 whitespace-pre-wrap text-[11px] leading-4 text-muted/80">
                          {message.thought}
                        </p>
                      ) : null}
                      {message.text ? (
                        <p className="whitespace-pre-wrap break-words">{message.text}</p>
                      ) : null}
                      {message.tools.length > 0 ? (
                        <div className="mt-1.5 space-y-1 border-t border-line/60 pt-1.5">
                          {message.tools.map((tool) => (
                            <div
                              key={tool.id}
                              className="flex items-center gap-1.5 text-[11px] text-muted"
                            >
                              <Wrench size={11} />
                              <span className="truncate">{tool.title}</span>
                              {tool.status ? (
                                <span className="shrink-0 text-muted/70">{tool.status}</span>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {message.suggestion ? (
                        <div className="mt-2 rounded-md border border-line bg-canvas">
                          <div className="flex items-center justify-between border-b border-line px-2 py-1 text-[10px] text-muted">
                            <span>建议 SQL</span>
                            <span>应用只写入编辑器，不会执行</span>
                          </div>
                          {targetTab ? (
                            <div className="max-h-40 overflow-auto py-1 font-mono text-[11px] leading-4">
                              {diff.map((line, index) => (
                                <div
                                  key={`${message.id}-${index}`}
                                  className={`whitespace-pre-wrap break-all px-2 ${
                                    line.kind === 'add'
                                      ? 'bg-emerald-500/10 text-emerald-300'
                                      : line.kind === 'remove'
                                        ? 'bg-red-500/10 text-red-300'
                                        : 'text-muted'
                                  }`}
                                >
                                  {line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  '}
                                  {line.text || ' '}
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="px-2 py-2 text-[10px] leading-4 text-muted">
                              目标 SQL Tab 已关闭或已切换连接，请重新发起。
                            </p>
                          )}
                          <div className="flex items-center justify-end gap-1 border-t border-line px-2 py-1">
                            <button
                              type="button"
                              onClick={() => dismissSuggestion('copilot', message.id)}
                              className="rounded px-2 py-0.5 text-[11px] text-muted transition-colors hover:text-ink"
                            >
                              放弃
                            </button>
                            <button
                              type="button"
                              disabled={!targetTab}
                              onClick={() => {
                                if (!targetTab || !message.suggestion) return
                                updateSql(targetTab.id, message.suggestion.sql)
                                dismissSuggestion('copilot', message.id)
                              }}
                              className="rounded bg-brand/15 px-2 py-0.5 text-[11px] text-brand transition-colors hover:bg-brand/20 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              应用到编辑器
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {message.role === 'assistant' &&
                      !message.text &&
                      !message.thought &&
                      message.tools.length === 0 &&
                      streaming ? (
                        <span className="text-[11px] text-muted">思考中…</span>
                      ) : null}
                    </div>
                  </div>
                )
              })
            )}
          </div>

          {approval ? (
            <div className="shrink-0 border-t border-line bg-brand/5 px-3 py-1.5">
              <p className="text-[11px] leading-4 text-ink">审批请求：{approval.title}</p>
              {approval.detail ? (
                <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded border border-line bg-canvas px-2 py-1 font-mono text-[10px] leading-4 text-ink">
                  {approval.detail}
                </pre>
              ) : null}
              <p className="text-[10px] leading-4 text-muted">60 秒内未处理将自动拒绝。</p>
              <div className="mt-1 flex flex-wrap justify-end gap-1">
                {approval.options
                  .filter((option) => option.kind === 'allow_once' || option.kind === 'allow_always')
                  .map((option) => (
                    <button
                      key={option.optionId}
                      type="button"
                      onClick={() => void respondApproval(option.optionId)}
                      className="rounded bg-brand/15 px-2 py-0.5 text-[11px] text-brand transition-colors hover:bg-brand/20"
                    >
                      {option.kind === 'allow_always' ? '始终允许' : '允许一次'}
                    </button>
                  ))}
                <button
                  type="button"
                  onClick={() => void respondApproval(null)}
                  className="rounded px-2 py-0.5 text-[11px] text-muted transition-colors hover:text-ink"
                >
                  拒绝
                </button>
              </div>
            </div>
          ) : null}

          {error ? (
            <p className="shrink-0 border-t border-line px-3 py-1.5 text-[11px] leading-4 text-red-400">
              {error}
            </p>
          ) : null}

          <div className="shrink-0 border-t border-line p-2">
            <div className="flex items-end gap-2 rounded-md border border-line bg-canvas px-2 py-1.5">
              <textarea
                rows={2}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    submit()
                  }
                }}
                placeholder={ready ? PLACEHOLDER[aiMode] : 'AI 引擎未就绪'}
                disabled={!ready}
                className="min-h-0 flex-1 resize-none bg-transparent text-[12px] text-ink placeholder:text-muted/60 focus:outline-none"
              />
              {streaming ? (
                <button
                  type="button"
                  onClick={() => void cancel(aiMode)}
                  className="grid h-6 w-6 shrink-0 place-items-center rounded bg-brand/15 text-brand"
                  title="停止"
                >
                  <Square size={11} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={submit}
                  disabled={!ready || !draft.trim()}
                  className="grid h-6 w-6 shrink-0 place-items-center rounded bg-brand/15 text-brand disabled:text-brand/40"
                  title="发送"
                >
                  <Send size={13} />
                </button>
              )}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 px-1 text-[10px] text-muted/70">
              <span className="truncate">{status?.model ?? 'deepseek'}</span>
              <span className="min-w-0 flex-1 truncate text-center">
                {aiMode === 'agent'
                  ? activeTab
                    ? `作用域：${activeTab.title}`
                    : '作用域：全部连接'
                  : activeSqlTab
                    ? `上下文：${activeSqlTab.title}`
                    : '未关联 SQL'}
              </span>
              <span className="shrink-0">
                {status?.state === 'ready'
                  ? '就绪'
                  : status?.state === 'starting'
                    ? '启动中…'
                    : status?.state === 'error'
                      ? '异常'
                      : '已停止'}
                {status?.state === 'error' || status?.state === 'stopped' ? (
                  <button
                    type="button"
                    onClick={() => void start()}
                    className="ml-1.5 text-brand hover:underline"
                  >
                    重试
                  </button>
                ) : null}
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
