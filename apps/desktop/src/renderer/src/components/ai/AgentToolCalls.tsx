import { ChevronDown, Sparkles, Wrench, XCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cx } from '../../lib/cx'
import type { AiToolNote } from '../../stores/ai.store'

const ROW_HEIGHT = 24

const TOOL_STATUS_LABEL: Record<string, string> = {
  running: '执行中',
  started: '执行中',
  pending: '等待中',
  completed: '完成',
  success: '完成',
  failed: '失败',
  error: '失败'
}

type Tone = 'run' | 'ok' | 'fail'

function toneOf(status: string): Tone {
  const value = status.toLowerCase()
  if (value.includes('fail') || value.includes('error')) return 'fail'
  if (value.includes('run') || value.includes('pending') || value.includes('start')) return 'run'
  return 'ok'
}

const CHIP_CLASS: Record<Tone, string> = {
  run: 'chip-warn',
  ok: 'chip-success',
  fail: 'chip-danger'
}

const TITLE_CLASS: Record<Tone, string> = {
  run: 'text-ink',
  ok: 'text-muted',
  fail: 'text-danger'
}

const ICON_CLASS: Record<Tone, string> = {
  run: 'text-ink/75',
  ok: 'text-muted/75',
  fail: 'text-danger'
}

/** 流式期间按 0.1s 刷新已工作时长；结束后停在最后读数。 */
function useWorkingMs(streaming: boolean): number {
  const [ms, setMs] = useState(0)
  const startRef = useRef<number>(Date.now())
  useEffect(() => {
    if (!streaming) return
    startRef.current = Date.now()
    setMs(0)
    const timer = window.setInterval(() => setMs(Date.now() - startRef.current), 100)
    return () => window.clearInterval(timer)
  }, [streaming])
  return ms
}

function formatWorking(ms: number): string {
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`
}

interface AgentToolCallsProps {
  compact?: boolean
  tools: AiToolNote[]
  streaming: boolean
  stopped?: boolean
}

function shortToolName(title: string): string {
  const name = title.trim()
  if (!name || name === '工具调用') return '工具调用'
  if (name.startsWith('mcp__')) {
    const index = name.lastIndexOf('__')
    if (index >= 5 && index + 2 < name.length) return name.slice(index + 2)
  }
  return name
}

/** 智能体工具调用：树状时间线（调用了 N 次工具 → 逐条工具 → 当前工具状态 → 工作时长）。 */
export function AgentToolCalls({ tools, streaming, stopped, compact }: AgentToolCallsProps) {
  const ms = useWorkingMs(streaming)
  // 流式执行中默认展开；调用结束后自动收起为一行摘要，点击可再展开
  const [openOverride, setOpenOverride] = useState<boolean | null>(null)
  const open = openOverride ?? (streaming && !compact)
  const failed = tools.filter((tool) => toneOf(tool.status) === 'fail').length
  const lastIndex = tools.length - 1
  const trunkHeight = (tools.length - 1) * ROW_HEIGHT + ROW_HEIGHT / 2
  const showWorking = streaming || ms > 0

  return (
    <div className="mb-2.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpenOverride(!open)}
        className="flex h-6 max-w-full items-center gap-1.5 rounded-lg pr-1.5 text-[10.5px] leading-none text-muted transition-colors hover:text-ink"
      >
        <span className="flex h-[14px] w-[14px] shrink-0 items-center justify-center">
          <Wrench size={11} strokeWidth={1.9} aria-hidden />
        </span>
        <span className="shrink-0 font-medium">调用了 {tools.length} 次工具</span>
        {failed > 0 ? (
          <span className="shrink-0 text-[10.5px] text-danger">· {failed} 项失败</span>
        ) : null}
        {stopped && !streaming && failed === 0 ? (
          <span className="shrink-0 text-[10.5px] text-warn">· 已停止</span>
        ) : null}
        <ChevronDown
          size={10}
          className={cx(
            'ml-0.5 shrink-0 text-muted/60 transition-transform duration-200',
            open && 'rotate-180'
          )}
          aria-hidden
        />
      </button>

      {open ? (
        <>
      <div className="relative mt-0.5 max-h-64 overflow-y-auto">
        <span
          aria-hidden
          className="absolute left-[7px] top-0 w-px bg-line"
          style={{ height: trunkHeight }}
        />
        {tools.map((tool, index) => {
          const tone = toneOf(tool.status)
          const isLast = index === lastIndex
          const label = TOOL_STATUS_LABEL[tool.status.toLowerCase()] ?? (tool.status || '完成')
          return (
            <div key={tool.id}>
              <div className="relative flex h-6 items-center pl-[14px]">
                <span aria-hidden className="absolute left-[7px] top-1/2 h-px w-[7px] bg-line" />
                <span className="flex h-6 w-[14px] shrink-0 items-center justify-center">
                  {tone === 'fail' ? (
                    <XCircle size={10} className={ICON_CLASS[tone]} aria-hidden />
                  ) : (
                    <Wrench
                      size={10}
                      strokeWidth={1.9}
                      className={cx(ICON_CLASS[tone], tone === 'run' && 'soft-pulse')}
                      aria-hidden
                    />
                  )}
                </span>
                <span
                  className={cx(
                    'agent-tool-fade min-w-0 flex-1 truncate pl-1.5 text-[10.5px] leading-none transition-colors',
                    TITLE_CLASS[tone]
                  )}
                  title={tool.title}
                >
                  {shortToolName(tool.title)}
                </span>
              </div>
              {isLast ? (
                <div className="relative flex h-6 items-center gap-1.5 pl-[30px]">
                  <span
                    aria-hidden
                    className="absolute left-[21px] top-[-5px] h-[17px] w-px bg-line"
                  />
                  <span aria-hidden className="absolute left-[21px] top-1/2 h-px w-[8px] bg-line" />
                  <span className="shrink-0 text-[10.5px] leading-none text-muted/70">状态</span>
                  <span className={cx('chip h-3.5 shrink-0 px-1 text-[9px]', CHIP_CLASS[tone])}>
                    {label}
                  </span>
                </div>
              ) : null}
            </div>
          )
        })}
      </div>

      {showWorking ? (
        <div className="mt-1 flex items-center gap-1.5 text-[10.5px] leading-none text-muted/55">
          <Sparkles
            size={10}
            fill="currentColor"
            className={cx('shrink-0', streaming && 'soft-pulse')}
            aria-hidden
          />
          <span className="tabular-nums">工作 {formatWorking(ms)}</span>
        </div>
      ) : null}
        </>
      ) : null}
    </div>
  )
}