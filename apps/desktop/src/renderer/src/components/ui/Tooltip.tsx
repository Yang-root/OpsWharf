import type { ComponentProps, ReactNode } from 'react'
import {
  OverlayArrow as AriaOverlayArrow,
  Tooltip as AriaTooltip,
  TooltipTrigger as AriaTooltipTrigger
} from 'react-aria-components'
import type { TooltipProps as AriaTooltipProps } from 'react-aria-components'
import { cx } from '../../lib/cx'

/**
 * BoardUI 风格轻量 Tooltip：React Aria 负责 hover/focus 唤起、Escape 关闭与
 * 碰撞避让（自动翻转 + 边缘偏移）；视觉为白底卡片、柔和阴影、淡入 + 轻微缩放。
 */
export type TooltipProps = Omit<AriaTooltipProps, 'children'> & {
  children?: ReactNode
  size?: 'sm' | 'md'
  showArrow?: boolean
}

export function Tooltip({ children, className, size = 'sm', showArrow = true, offset = 10, ...props }: TooltipProps) {
  return (
    <AriaTooltip
      offset={offset}
      {...props}
      className={(state) =>
        cx(
          'pointer-events-none z-[120] max-w-[260px] select-none rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] text-ink shadow-[var(--app-shadow-dropdown)]',
          size === 'sm' ? 'px-2.5 py-1.5 text-[11px] font-medium' : 'px-3 py-2 text-[12px]',
          'origin-[var(--trigger-anchor-point)] transition duration-200 ease-out',
          'data-[entering]:scale-90 data-[entering]:opacity-0 data-[entering]:blur-[3px]',
          'data-[exiting]:scale-90 data-[exiting]:opacity-0 data-[exiting]:blur-[3px]',
          typeof className === 'function' ? className(state) : className
        )
      }
    >
      {showArrow && (
        <AriaOverlayArrow>
          {({ placement }) => {
            const caret =
              placement === 'bottom'
                ? { width: 12, height: 7, path: 'M0 7 L6 1 L12 7' }
                : placement === 'left'
                  ? { width: 7, height: 12, path: 'M0 0 L6 6 L0 12' }
                  : placement === 'right'
                    ? { width: 7, height: 12, path: 'M7 0 L1 6 L7 12' }
                    : { width: 12, height: 7, path: 'M0 0 L6 6 L12 0' }
            return (
              <svg
                width={caret.width}
                height={caret.height}
                viewBox={`0 0 ${caret.width} ${caret.height}`}
                className="block overflow-visible stroke-line"
                style={{ fill: 'var(--app-panel)' }}
              >
                <path d={caret.path} />
              </svg>
            )
          }}
        </AriaOverlayArrow>
      )}
      {children}
    </AriaTooltip>
  )
}

export type TooltipTriggerProps = ComponentProps<typeof AriaTooltipTrigger>

export function TooltipTrigger({ delay = 0, closeDelay = 0, ...props }: TooltipTriggerProps) {
  return <AriaTooltipTrigger delay={delay} closeDelay={closeDelay} {...props} />
}
