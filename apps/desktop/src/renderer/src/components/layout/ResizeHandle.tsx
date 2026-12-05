import { useRef, useState, type PointerEvent } from 'react'

interface ResizeHandleProps {
  onDrag: (dx: number) => void
  onReset: () => void
  label: string
  value: number
  min: number
  max: number
  reverse?: boolean
}

/** 竖向分隔条：拖动时按增量上报，宽度限位由 store 负责。 */
export function ResizeHandle({ onDrag, onReset, label, value, min, max, reverse = false }: ResizeHandleProps) {
  const lastX = useRef(0)
  const [dragging, setDragging] = useState(false)

  function handlePointerDown(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    lastX.current = event.clientX
    setDragging(true)
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>): void {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const dx = event.clientX - lastX.current
    if (dx === 0) return
    lastX.current = event.clientX
    onDrag(dx)
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>): void {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setDragging(false)
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={`${value} 像素`}
      tabIndex={0}
      title={`${label} · 拖动或方向键调整 · 双击恢复默认`}
      className={`resize-handle group relative z-10 -mx-px w-1.5 shrink-0 touch-none cursor-col-resize ${dragging ? 'is-dragging' : ''}`}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 8
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          onDrag(event.key === 'ArrowLeft' ? -step : step)
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          const target = event.key === 'Home' ? min : max
          onDrag((target - value) * (reverse ? -1 : 1))
        } else if (event.key === 'Enter') {
          event.preventDefault()
          onReset()
        }
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={() => setDragging(false)}
    >
      <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-line transition-colors group-hover:bg-brand/70 group-active:bg-brand" />
    </div>
  )
}
