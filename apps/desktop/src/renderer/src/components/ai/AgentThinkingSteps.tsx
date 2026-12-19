import { cx } from '../../lib/cx'

export type AgentThinkingStep = 'think' | 'tool' | 'write'

const STEP_META: Record<AgentThinkingStep, { label: string; hint: string }> = {
  think: { label: '思考', hint: '思考中' },
  tool: { label: '调用工具', hint: '正在调用工具' },
  write: { label: '写下答案', hint: '正在写下答案' }
}

const CELLS = [0, 1, 2, 3, 4, 5, 6, 7, 8]

/** 3×3 像素格：思考走对角波，调用工具走逐列扫描。 */
function PixelGrid({ mode }: { mode: 'wave' | 'scan' }) {
  return (
    <span
      className="grid h-[14px] w-[14px] shrink-0 grid-cols-3 grid-rows-3 gap-[2px]"
      aria-hidden
    >
      {CELLS.map((index) => {
        const row = Math.floor(index / 3)
        const col = index % 3
        const order = mode === 'wave' ? row + col : col * 3 + row
        return (
          <span
            key={index}
            className="agent-think-cell rounded-[0.5px]"
            style={{ animationDelay: `${order * 95}ms` }}
          />
        )
      })}
    </span>
  )
}

/** 写下答案：∞ 轨迹上有一段深色笔迹循环游走。 */
const LOOP_PATH =
  'M9 5C7.6 2.6 6.2 1 4.4 1 2.2 1 1 2.8 1 5s1.2 4 3.4 4C6.2 9 7.6 7.4 9 5c1.4-2.4 2.8-4 4.6-4C15.8 1 17 2.8 17 5s-1.2 4-3.4 4C11.8 9 10.4 7.4 9 5Z'

function LoopMark() {
  return (
    <svg viewBox="0 0 18 10" className="h-[10px] w-[18px] shrink-0" fill="none" aria-hidden>
      <path d={LOOP_PATH} stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.3" />
      <path
        d={LOOP_PATH}
        pathLength={100}
        className="agent-think-loop"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  )
}

function StepIcon({ step }: { step: AgentThinkingStep }) {
  if (step === 'think') return <PixelGrid mode="wave" />
  if (step === 'tool') return <PixelGrid mode="scan" />
  return <LoopMark />
}

interface AgentThinkingStepsProps {
  /** 当前真实所处的阶段；只展示这一行，阶段切换时旧行退出、新行动画进入。 */
  active: AgentThinkingStep
  className?: string
}

/** 智能体当前状态行：思考 / 调用工具 / 写下答案，按实际阶段单独展示。 */
export function AgentThinkingSteps({ active, className }: AgentThinkingStepsProps) {
  const meta = STEP_META[active]
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={`智能体状态：${meta.hint}`}
      className={cx('flex py-2', className)}
    >
      <div
        key={active}
        className="flex animate-[rise-in_180ms_ease-out] items-center gap-1.5 text-[13px] leading-none text-muted"
      >
        <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center">
          <StepIcon step={active} />
        </span>
        <span>{meta.label}</span>
      </div>
    </div>
  )
}