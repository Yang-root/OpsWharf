import { useEffect, useRef, useState } from 'react'

/** 流式输出时每秒展开的字数 */
const STREAM_CPS = 36
/** 模型回复结束后，剩余缓冲每秒追平的字数 */
const CATCH_UP_CPS = 150

export interface SmoothText {
  text: string
  /** 仍在逐字展开中（包括流结束后的收尾） */
  typing: boolean
}

/**
 * 把流式文本按固定速度逐字展开，避免整段答案一次弹出。
 * 历史消息（非流式）直接返回完整内容。
 */
export function useSmoothText(full: string, streaming: boolean): SmoothText {
  const [shown, setShown] = useState(() => (streaming ? 0 : full.length))
  const fullRef = useRef(full)
  fullRef.current = full
  const liveRef = useRef(streaming)
  liveRef.current = streaming
  const shownRef = useRef(shown)
  shownRef.current = shown

  const pending = streaming || shown < full.length

  useEffect(() => {
    if (!pending) return
    let raf = 0
    let last = performance.now()
    let carry = 0
    const tick = (now: number): void => {
      const target = fullRef.current.length
      const current = shownRef.current
      if (current >= target) {
        carry = 0
      } else {
        const dt = Math.min(0.1, Math.max(0, (now - last) / 1000))
        carry += dt * (liveRef.current ? STREAM_CPS : CATCH_UP_CPS)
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
  }, [pending])

  if (!streaming && shown >= full.length) return { text: full, typing: false }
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