import { useEffect, useRef, useState } from 'react'

/** 流式输出时每秒展开的字数 */
const STREAM_CPS = 36

export interface SmoothText {
  text: string
  /** 仍在流式接收中 */
  typing: boolean
}

/**
 * 把流式文本按固定速度逐字展开，避免整段答案一次弹出。
 * 结束事件到达后直接展示全文，避免自检后一次交付的长答复继续等待逐字动画。
 */
export function useSmoothText(full: string, streaming: boolean): SmoothText {
  const [shown, setShown] = useState(() => (streaming ? 0 : full.length))
  const fullRef = useRef(full)
  fullRef.current = full
  const shownRef = useRef(shown)
  shownRef.current = shown

  useEffect(() => {
    if (!streaming) return
    let raf = 0
    let last = performance.now()
    let carry = 0
    const tick = (now: number): void => {
      const target = fullRef.current.length
      const current = shownRef.current
      if (current >= target) {
        carry = 0
      } else {
        // A background Electron window may receive only one frame per second.
        const dt = Math.min(1, Math.max(0, (now - last) / 1000))
        carry += dt * STREAM_CPS
        const add = Math.floor(carry)
        if (add > 0) {
          carry -= add
          const next = Math.min(target, current + add)
          shownRef.current = next
          setShown(next)
        }
      }
      last = now
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [streaming])

  if (!streaming) return { text: full, typing: false }
  return { text: full.slice(0, Math.min(shown, full.length)), typing: true }
}

/**
 * 逐字展开过程中，暂缓露出尚未闭合的行内标记（**、~~、`），
 * 避免答案里短暂出现半截原始符号；闭合后再连同内容一起出现。
 */
export function stabilizeStreamingMarkdown(text: string): string {
  let out = text
  if (out.split('**').length % 2 === 0) out = out.slice(0, out.lastIndexOf('**'))
  if (out.split('~~').length % 2 === 0) out = out.slice(0, out.lastIndexOf('~~'))
  if (!out.includes('```') && out.split('`').length % 2 === 0) out = out.slice(0, out.lastIndexOf('`'))
  return out.replace(/\*+$/, '')
}
