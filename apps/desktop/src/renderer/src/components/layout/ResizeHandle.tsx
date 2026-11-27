import { useRef, type PointerEvent } from 'react'

interface ResizeHandleProps {
  onDrag: (dx: number) => void
}

/** 竖向分隔条：拖动时按增量上报，宽度限位由 store 负责。 */
export function ResizeHandle({ onDrag }: ResizeHandleProps) {
  const lastX = useRef(0)

  function handlePointerDown(event: PointerEvent<HTMLDivElement>): void {
    event.currentTarget.setPointerCapture(event.pointerId)
    lastX.current = event.clientX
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
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      className="group relative w-1 shrink-0 cursor-col-resize"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-line transition-colors group-hover:bg-brand/60" />
    </div>
  )
}
