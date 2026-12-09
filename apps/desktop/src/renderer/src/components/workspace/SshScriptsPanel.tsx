import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  History,
  Loader2,
  Play,
  Plus,
  Save,
  Square,
  Trash2,
  X
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ScriptDefinition,
  ScriptInput,
  ScriptInterpreter,
  ScriptRunDetail,
  ScriptRunPreview,
  ScriptRunStatus,
  ScriptRunSummary
} from '@shared/api'

interface SshScriptsPanelProps {
  connectionId: string
  active: boolean
}

interface Draft {
  id: string | null
  name: string
  interpreter: ScriptInterpreter
  content: string
  argsText: string
  workdir: string
  timeoutSec: string
}

const EMPTY_DRAFT: Draft = {
  id: null,
  name: '',
  interpreter: 'bash',
  content: '',
  argsText: '',
  workdir: '',
  timeoutSec: '60'
}

const STATUS_TEXT: Record<ScriptRunStatus, string> = {
  running: '运行中',
  succeeded: '执行成功',
  failed: '执行失败',
  timedout: '执行超时',
  cancelled: '已取消'
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

function toDraft(definition: ScriptDefinition): Draft {
  return {
    id: definition.id,
    name: definition.name,
    interpreter: definition.interpreter,
    content: definition.content,
    argsText: definition.args.join('\n'),
    workdir: definition.workdir,
    timeoutSec: String(Math.round(definition.timeoutMs / 1000))
  }
}

function draftToInput(draft: Draft, connectionId: string): ScriptInput {
  return {
    ...(draft.id ? { id: draft.id } : {}),
    name: draft.name.trim(),
    connectionId,
    interpreter: draft.interpreter,
    content: draft.content,
    args: draft.argsText.split('\n').filter((line) => line.length > 0),
    workdir: draft.workdir.trim(),
    timeoutMs: Math.round(Number(draft.timeoutSec) * 1000)
  }
}

function statusClass(status: ScriptRunStatus): string {
  if (status === 'succeeded') return 'text-success'
  if (status === 'running') return 'text-brand'
  if (status === 'cancelled') return 'text-muted'
  return 'text-danger'
}

export function SshScriptsPanel({ connectionId, active }: SshScriptsPanelProps) {
  const [scripts, setScripts] = useState<ScriptDefinition[]>([])
  const [scriptsLoading, setScriptsLoading] = useState(false)
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [busy, setBusy] = useState<'save' | 'prepare' | 'execute' | 'delete' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [verifyEnabled, setVerifyEnabled] = useState(false)
  const [verifyContent, setVerifyContent] = useState('')
  const [verifyInterpreter, setVerifyInterpreter] = useState<ScriptInterpreter>('bash')
  const [verifyTimeoutSec, setVerifyTimeoutSec] = useState('30')

  const [preview, setPreview] = useState<ScriptRunPreview | null>(null)
  const [prodName, setProdName] = useState('')

  const [runId, setRunId] = useState<string | null>(null)
  const [runStatus, setRunStatus] = useState<ScriptRunStatus | null>(null)
  const [runSummary, setRunSummary] = useState<ScriptRunDetail | null>(null)
  const [stdout, setStdout] = useState('')
  const [stderr, setStderr] = useState('')
  const [verifyOutput, setVerifyOutput] = useState('')
  const [history, setHistory] = useState<ScriptRunSummary[]>([])

  const runIdRef = useRef<string | null>(null)
  useEffect(() => {
    runIdRef.current = runId
  }, [runId])

  const refreshScripts = useCallback(async () => {
    setScriptsLoading(true)
    try {
      const items = await window.api.scripts.list()
      setScripts(items.filter((item) => item.connectionId === connectionId))
    } catch (cause) {
      setError(toMessage(cause))
    } finally {
      setScriptsLoading(false)
    }
  }, [connectionId])

  const refreshHistory = useCallback(async () => {
    try {
      const items = await window.api.scripts.runs({ connectionId, limit: 20 })
      setHistory(items)
    } catch {
      // 历史读取失败不阻断当前操作
    }
  }, [connectionId])

  useEffect(() => {
    if (!active) return
    void refreshScripts()
    void refreshHistory()
  }, [active, refreshScripts, refreshHistory])

  const loadRunDetail = useCallback(async (id: string) => {
    try {
      const detail: ScriptRunDetail | null = await window.api.scripts.runDetail(id)
      if (!detail) return
      setRunId(detail.id)
      setRunStatus(detail.status)
      setRunSummary(detail)
      setStdout(detail.stdout)
      setStderr(detail.stderr)
      setVerifyOutput(detail.verifyOutput)
    } catch (cause) {
      setError(toMessage(cause))
    }
  }, [])

  useEffect(() => {
    if (!active) return
    const off = window.api.scripts.onEvent((event) => {
      if (event.runId !== runIdRef.current) return
      if (event.type === 'output') {
        if (event.stream === 'stdout') setStdout((value) => value + (event.chunk ?? ''))
        else if (event.stream === 'stderr') setStderr((value) => value + (event.chunk ?? ''))
        else setVerifyOutput((value) => value + (event.chunk ?? ''))
        return
      }
      if (event.status) {
        setRunStatus(event.status)
        if (event.status !== 'running') {
          void loadRunDetail(event.runId)
          void refreshHistory()
        }
      }
    })
    return off
  }, [active, loadRunDetail, refreshHistory])

  function selectScript(definition: ScriptDefinition) {
    setDraft(toDraft(definition))
    setNotice(null)
    setError(null)
    setRunSummary(null)
  }

  function startNew() {
    setDraft(EMPTY_DRAFT)
    setNotice(null)
    setError(null)
    setRunSummary(null)
    setStdout('')
    setStderr('')
    setVerifyOutput('')
    setRunId(null)
    setRunStatus(null)
  }

  async function handleSave() {
    setBusy('save')
    setError(null)
    setNotice(null)
    try {
      const saved = await window.api.scripts.save(draftToInput(draft, connectionId))
      setDraft(toDraft(saved))
      await refreshScripts()
      setNotice(`已保存版本 ${saved.version}`)
    } catch (cause) {
      setError(toMessage(cause))
    } finally {
      setBusy(null)
    }
  }

  async function handleDelete() {
    if (!draft.id) return
    if (!window.confirm(`确认删除脚本「${draft.name}」？历史运行记录会保留。`)) return
    setBusy('delete')
    setError(null)
    try {
      await window.api.scripts.remove(draft.id)
      startNew()
      await refreshScripts()
      setNotice('脚本已删除')
    } catch (cause) {
      setError(toMessage(cause))
    } finally {
      setBusy(null)
    }
  }

  async function handlePrepare() {
    setBusy('prepare')
    setError(null)
    setNotice(null)
    try {
      const verify = verifyEnabled
        ? {
            interpreter: verifyInterpreter,
            content: verifyContent,
            timeoutMs: Math.round(Number(verifyTimeoutSec) * 1000)
          }
        : undefined
      const result = await window.api.scripts.prepare({
        origin: 'ui',
        definition: draftToInput(draft, connectionId),
        ...(verify ? { verify } : {})
      })
      setPreview(result)
      setProdName('')
    } catch (cause) {
      setError(toMessage(cause))
    } finally {
      setBusy(null)
    }
  }

  async function handleExecute() {
    if (!preview) return
    setBusy('execute')
    setError(null)
    try {
      const result = await window.api.scripts.execute({
        previewId: preview.previewId,
        ...(preview.env === 'prod' ? { confirmedName: prodName } : {})
      })
      setPreview(null)
      setRunId(result.runId)
      runIdRef.current = result.runId
      setRunStatus('running')
      setRunSummary(null)
      setStdout('')
      setStderr('')
      setVerifyOutput('')
      void refreshHistory()
    } catch (cause) {
      setError(toMessage(cause))
    } finally {
      setBusy(null)
    }
  }

  async function handleCancel() {
    if (!runId) return
    try {
      await window.api.scripts.cancel(runId)
    } catch (cause) {
      setError(toMessage(cause))
    }
  }

  const running = runStatus === 'running'
  const prodReady = preview?.env !== 'prod' || prodName === preview?.connectionName

  return (
    <div className="flex h-full min-h-0 bg-panel">
      <aside className="flex w-[230px] shrink-0 flex-col border-r border-line">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-line px-2">
          <span className="text-[12px] font-medium text-ink">脚本库</span>
          <button type="button" onClick={startNew} className="btn btn-ghost h-6 px-1.5 text-[12px]">
            <Plus size={12} />
            新建
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-1.5">
          {scriptsLoading && <p className="px-2 py-3 text-[12px] text-muted">加载中…</p>}
          {!scriptsLoading && scripts.length === 0 && (
            <p className="px-2 py-3 text-[12px] leading-5 text-muted">还没有脚本。填写右侧内容后保存。</p>
          )}
          {scripts.map((definition) => (
            <button
              key={definition.id}
              type="button"
              onClick={() => selectScript(definition)}
              className={`mb-1 flex w-full flex-col rounded-lg border px-2 py-1.5 text-left ${
                draft.id === definition.id
                  ? 'border-brand/30 bg-brand-soft'
                  : 'border-transparent hover:bg-panel-soft'
              }`}
            >
              <span className="truncate text-[12px] font-medium text-ink">{definition.name}</span>
              <span className="mt-0.5 text-[12px] text-muted">
                {definition.interpreter} · v{definition.version}
              </span>
            </button>
          ))}
        </div>

        <div className="flex h-10 shrink-0 items-center gap-1 border-y border-line px-2">
          <History size={12} className="text-muted" />
          <span className="text-[12px] font-medium text-ink">最近运行</span>
        </div>
        <div className="h-40 shrink-0 overflow-auto p-1.5">
          {history.length === 0 && <p className="px-2 py-2 text-[12px] text-muted">暂无记录</p>}
          {history.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => void loadRunDetail(item.id)}
              className="mb-1 flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left hover:bg-panel-soft"
            >
              <span className="min-w-0">
                <span className="block truncate text-[12px] text-ink">{item.scriptName}</span>
                <span className="text-[11px] text-muted">
                  {item.startedAt ? new Date(item.startedAt).toLocaleString() : ''}
                </span>
              </span>
              <span className={`shrink-0 text-[11px] ${statusClass(item.status)}`}>
                {STATUS_TEXT[item.status]}
              </span>
            </button>
          ))}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="shrink-0 border-b border-line px-3 py-2">
          <div className="flex items-center gap-2">
            <input
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              placeholder="脚本名称"
              className="field h-8 min-w-0 flex-1 text-[12px]"
            />
            <select
              value={draft.interpreter}
              onChange={(event) =>
                setDraft({ ...draft, interpreter: event.target.value as ScriptInterpreter })
              }
              className="field h-8 w-[100px] text-[12px]"
            >
              <option value="bash">bash</option>
              <option value="sh">sh</option>
              <option value="python3">python3</option>
            </select>
            <label className="flex items-center gap-1 text-[12px] text-muted">
              超时
              <input
                value={draft.timeoutSec}
                onChange={(event) => setDraft({ ...draft, timeoutSec: event.target.value })}
                inputMode="numeric"
                className="field h-8 w-[64px] text-center font-mono text-[12px]"
              />
              秒
            </label>
          </div>
          <div className="mt-1.5 grid grid-cols-[1fr_180px] gap-2">
            <textarea
              value={draft.argsText}
              onChange={(event) => setDraft({ ...draft, argsText: event.target.value })}
              rows={2}
              spellCheck={false}
              placeholder="参数：每行一个，按字面量传入"
              className="field resize-none px-2 py-1 font-mono text-[12px]"
            />
            <input
              value={draft.workdir}
              onChange={(event) => setDraft({ ...draft, workdir: event.target.value })}
              placeholder="相对 home 的工作目录（可空）"
              className="field h-[52px] px-2 font-mono text-[12px]"
            />
          </div>
        </div>

        <textarea
          value={draft.content}
          onChange={(event) => setDraft({ ...draft, content: event.target.value })}
          spellCheck={false}
          placeholder={'#!/usr/bin/env bash\nset -euo pipefail\n\n# 在此编写脚本'}
          className="field min-h-[140px] flex-1 resize-none rounded-none border-0 px-3 py-2 font-mono text-[12px] leading-5"
        />

        <div className="shrink-0 border-t border-line px-3 py-2">
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            <input
              type="checkbox"
              checked={verifyEnabled}
              onChange={(event) => setVerifyEnabled(event.target.checked)}
            />
            执行后运行验证脚本
          </label>
          {verifyEnabled && (
            <div className="mt-1.5 flex gap-2">
              <textarea
                value={verifyContent}
                onChange={(event) => setVerifyContent(event.target.value)}
                rows={2}
                spellCheck={false}
                placeholder="验证脚本内容，退出码 0 视为通过"
                className="field min-h-[44px] flex-1 resize-none px-2 py-1 font-mono text-[12px]"
              />
              <div className="flex w-[92px] shrink-0 flex-col gap-1">
                <select
                  value={verifyInterpreter}
                  onChange={(event) =>
                    setVerifyInterpreter(event.target.value as ScriptInterpreter)
                  }
                  className="field h-7 text-[12px]"
                >
                  <option value="bash">bash</option>
                  <option value="sh">sh</option>
                  <option value="python3">python3</option>
                </select>
                <input
                  value={verifyTimeoutSec}
                  onChange={(event) => setVerifyTimeoutSec(event.target.value)}
                  inputMode="numeric"
                  placeholder="超时秒"
                  className="field h-7 text-center font-mono text-[12px]"
                />
              </div>
            </div>
          )}

          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handlePrepare()}
              disabled={busy !== null || running || !draft.content.trim()}
              className="btn btn-primary h-7 px-2.5 text-[12px]"
            >
              {busy === 'prepare' ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
              预览并运行
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={busy !== null || !draft.name.trim() || !draft.content.trim()}
              className="btn btn-secondary h-7 px-2 text-[12px]"
            >
              {busy === 'save' ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
              保存
            </button>
            {draft.id && (
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={busy !== null}
                className="btn btn-ghost h-7 px-2 text-[12px] hover:text-danger"
              >
                <Trash2 size={12} />
                删除
              </button>
            )}
            {running && (
              <button
                type="button"
                onClick={() => void handleCancel()}
                className="btn btn-ghost h-7 px-2 text-[12px] hover:text-danger"
              >
                <Square size={11} />
                取消
              </button>
            )}
            <span className="ml-auto text-[12px] text-muted">
              {draft.id ? `已保存 · v${scripts.find((item) => item.id === draft.id)?.version ?? 1}` : '未保存'}
            </span>
          </div>

          {error && (
            <p className="mt-1.5 flex items-start gap-1 text-[12px] text-danger">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              {error}
            </p>
          )}
          {notice && !error && <p className="mt-1.5 text-[12px] text-success">{notice}</p>}
        </div>

        <div className="h-[210px] shrink-0 border-t border-line bg-panel-soft">
          <div className="flex h-8 items-center gap-2 border-b border-line px-3">
            <Code2 size={12} className="text-muted" />
            <span className="text-[12px] text-muted">输出</span>
            {runStatus && (
              <span className={`text-[12px] ${statusClass(runStatus)}`}>{STATUS_TEXT[runStatus]}</span>
            )}
            {runSummary?.exitCode !== null && runSummary?.exitCode !== undefined && (
              <span className="text-[12px] text-muted">退出码 {runSummary.exitCode}</span>
            )}
            {runSummary?.durationMs != null && (
              <span className="text-[12px] text-muted">{runSummary.durationMs} ms</span>
            )}
            {runSummary?.verifyStatus && runSummary.verifyStatus !== 'skipped' && (
              <span
                className={`flex items-center gap-1 text-[12px] ${
                  runSummary.verifyStatus === 'passed' ? 'text-success' : 'text-danger'
                }`}
              >
                {runSummary.verifyStatus === 'passed' ? (
                  <CheckCircle2 size={11} />
                ) : (
                  <AlertTriangle size={11} />
                )}
                验证{runSummary.verifyStatus === 'passed' ? '通过' : '失败'}
              </span>
            )}
            {runSummary?.outputTruncated && <span className="text-[12px] text-warn">输出已截断</span>}
            {runSummary?.cleanupWarning && (
              <span className="truncate text-[12px] text-warn" title={runSummary.cleanupWarning}>
                清理告警：{runSummary.cleanupWarning}
              </span>
            )}
          </div>
          <div className="h-[calc(100%-2rem)] overflow-auto px-3 py-2 font-mono text-[12px] leading-5">
            {!stdout && !stderr && !verifyOutput && (
              <p className="text-muted">运行脚本后，输出会显示在这里。</p>
            )}
            {stdout && <pre className="whitespace-pre-wrap break-all text-ink">{stdout}</pre>}
            {stderr && <pre className="whitespace-pre-wrap break-all text-danger">{stderr}</pre>}
            {verifyOutput && (
              <div className="mt-2 border-t border-line pt-2">
                <p className="text-muted">验证脚本输出</p>
                <pre className="whitespace-pre-wrap break-all text-ink">{verifyOutput}</pre>
              </div>
            )}
          </div>
        </div>
      </div>

      {preview &&
        createPortal(
          <div className="dialog-backdrop">
            <div className="flex max-h-[86vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]">
              <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
                <div>
                  <p className="text-[12px] font-semibold text-ink">确认执行脚本</p>
                  <p className="mt-0.5 text-[12px] text-muted">
                    {preview.connectionName} · {preview.scriptName} · {preview.env} · {preview.interpreter}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreview(null)}
                  aria-label="关闭"
                  className="icon-btn -mr-1 -mt-1 h-7 w-7"
                >
                  <X size={14} />
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
                <dl className="grid grid-cols-[88px_1fr] gap-x-2 gap-y-1 text-[12px]">
                  <dt className="text-muted">工作目录</dt>
                  <dd className="font-mono text-ink">{preview.workdir || 'home'}</dd>
                  <dt className="text-muted">超时</dt>
                  <dd className="text-ink">{Math.round(preview.timeoutMs / 1000)} 秒</dd>
                  <dt className="text-muted">参数</dt>
                  <dd className="font-mono text-ink">
                    {preview.args.length === 0 ? '无' : preview.args.join('  ')}
                  </dd>
                  <dt className="text-muted">内容哈希</dt>
                  <dd className="font-mono text-ink">{preview.contentHash.slice(0, 12)}</dd>
                </dl>

                <p className="mt-3 text-[12px] text-muted">脚本全文</p>
                <pre className="mt-1 max-h-[30vh] overflow-auto rounded-lg border border-line bg-panel-soft px-2 py-1.5 font-mono text-[12px] leading-5 text-ink">
                  {preview.content}
                </pre>

                {preview.verify && (
                  <>
                    <p className="mt-2 text-[12px] text-muted">验证脚本</p>
                    <pre className="mt-1 max-h-[16vh] overflow-auto rounded-lg border border-line bg-panel-soft px-2 py-1.5 font-mono text-[12px] leading-5 text-ink">
                      {preview.verify.content}
                    </pre>
                  </>
                )}

                {preview.env === 'prod' && (
                  <label className="mt-3 block">
                    <span className="text-[12px] text-danger">
                      生产连接：输入连接名「{preview.connectionName}」确认
                    </span>
                    <input
                      value={prodName}
                      onChange={(event) => setProdName(event.target.value)}
                      autoFocus
                      spellCheck={false}
                      className="field mt-1 h-8 w-full font-mono text-[12px]"
                    />
                  </label>
                )}
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-4 py-3">
                <button
                  type="button"
                  onClick={() => setPreview(null)}
                  className="btn btn-ghost h-8 px-2.5 text-[12px]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleExecute()}
                  disabled={busy !== null || !prodReady}
                  className="btn btn-primary h-8 px-3 text-[12px]"
                >
                  {busy === 'execute' ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                  确认执行
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
