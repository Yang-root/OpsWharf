import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ToggleButton as AriaToggleButton,
  ToggleButtonGroup as AriaToggleButtonGroup
} from 'react-aria-components'
import { cx } from '../../lib/cx'

export interface SegmentedOption {
  id: string
  label: React.ReactNode
  disabled?: boolean
  icon?: React.ReactNode
}

interface Thumb {
  left: number
  top: number
  width: number
  height: number
}

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

/**
 * BoardUI 风格分段控件：React Aria ToggleButtonGroup（单选、方向键移动、
 * Space/Enter 选择、自带 aria-pressed 语义）；选中块为滑动白底滑块。
 */
export function SegmentedControl({
  value,
  onChange,
  options,
  size = 'md',
  className,
  'aria-label': ariaLabel
}: {
  value: string
  onChange: (value: string) => void
  options: SegmentedOption[]
  size?: 'sm' | 'md'
  className?: string
  'aria-label'?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = useState<Thumb | null>(null)

  useIsoLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = (): void => {
      const selected = el.querySelector<HTMLElement>('[data-selected]')
      if (selected) {
        setThumb({
          left: selected.offsetLeft,
          top: selected.offsetTop,
          width: selected.offsetWidth,
          height: selected.offsetHeight
        })
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    const observeItems = (): void => {
      el.querySelectorAll('button').forEach((item) => observer.observe(item))
    }
    observeItems()
    const mutation = new MutationObserver(() => {
      observeItems()
      measure()
    })
    mutation.observe(el, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
      attributeFilter: ['data-selected']
    })
    return () => {
      mutation.disconnect()
      observer.disconnect()
    }
  }, [value, options.length])

  const setRefs = (node: HTMLDivElement | null): void => {
    ref.current = node
  }

  return (
    <AriaToggleButtonGroup
      ref={setRefs}
      aria-label={ariaLabel}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[value]}
      onSelectionChange={(keys) => {
        const next = Array.from(keys)[0]
        if (typeof next === 'string' && next !== value) onChange(next)
      }}
      className={cx(
        'relative inline-flex w-fit items-center gap-0.5 rounded-2lg bg-[var(--app-segmented-track)]',
        size === 'sm' ? 'p-[3px]' : 'p-1',
        className
      )}
    >
      {thumb && (
        <span
          aria-hidden
          className="pointer-events-none absolute left-0 top-0 rounded-[7px] bg-[var(--app-segmented-thumb)] shadow-[0_1px_2px_rgb(0_0_0/8%),0_1px_1px_rgb(0_0_0/4%)] transition-[transform,width,height] duration-200 ease"
          style={{
            transform: `translate(${thumb.left}px, ${thumb.top}px)`,
            width: thumb.width,
            height: thumb.height
          }}
        />
      )}
      {options.map((option) => (
        <AriaToggleButton
          key={option.id}
          id={option.id}
          isDisabled={option.disabled}
          className={({ isSelected, isFocusVisible }) =>
            cx(
              'relative z-10 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[7px] text-center whitespace-nowrap outline-none transition-colors duration-200',
              size === 'sm' ? 'h-6 px-2 text-[11px]' : 'h-7 px-2.5 text-[12px]',
              isSelected ? 'font-medium text-ink' : 'text-muted hover:text-ink',
              isFocusVisible && 'ring-2 ring-brand/60',
              option.disabled && 'cursor-not-allowed opacity-45'
            )
          }
        >
          {option.icon}
          {option.label}
        </AriaToggleButton>
      ))}
    </AriaToggleButtonGroup>
  )
}
