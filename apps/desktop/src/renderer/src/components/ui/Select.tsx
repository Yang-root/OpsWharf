import type { ReactNode } from 'react'
import {
  Button as AriaButton,
  Label as AriaLabel,
  ListBox as AriaListBox,
  ListBoxItem as AriaListBoxItem,
  Popover as AriaPopover,
  Select as AriaSelect,
  SelectValue as AriaSelectValue
} from 'react-aria-components'
import { Check, ChevronDown } from 'lucide-react'
import { cx } from '../../lib/cx'

export interface SelectOption {
  id: string
  label: ReactNode
  /** 无障碍名称与类型筛选用的纯文本；缺省回退到 id。 */
  textValue?: string
  disabled?: boolean
}

export interface SelectProps {
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  'aria-label'?: string
  label?: ReactNode
  placeholder?: string
  disabled?: boolean
  size?: 'sm' | 'md'
  className?: string
  triggerClassName?: string
}

/**
 * BoardUI 风格下拉选择器：React Aria Select 提供键盘导航、类型筛选、
 * aria-expanded/controls 关联与弹层碰撞避让；弹层为圆角面板 + 柔和阴影。
 */
export function Select({
  value,
  onChange,
  options,
  label,
  placeholder,
  disabled,
  size = 'md',
  className,
  triggerClassName,
  ...aria
}: SelectProps) {
  return (
    <AriaSelect
      selectedKey={value || null}
      onSelectionChange={(key) => {
        if (key !== null) onChange(String(key))
      }}
      isDisabled={disabled}
      placeholder={placeholder}
      aria-label={aria['aria-label']}
      className={cx('flex flex-col gap-1.5', className)}
    >
      {label ? <AriaLabel className="text-[12px] font-medium text-muted">{label}</AriaLabel> : null}
      <AriaButton
        className={cx(
          'flex w-full cursor-pointer items-center justify-between gap-2 rounded-2lg border border-line bg-panel text-left text-ink shadow-[var(--app-shadow-card)]',
          'transition-[background-color,border-color,box-shadow] duration-150 ease',
          'hover:border-line-strong hover:bg-panel-soft',
          'data-[focus-visible]:border-[var(--app-brand-focus)] data-[focus-visible]:ring-[3px] data-[focus-visible]:ring-brand/15',
          'outline-none',
          'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-55',
          size === 'sm' ? 'h-7 px-2 text-[12px]' : 'h-8 px-2.5 text-[12px] font-medium',
          triggerClassName
        )}
      >
        <AriaSelectValue className="min-w-0 flex-1 truncate">
          {({ selectedText, defaultChildren }) => (
            <span className={cx('block truncate', !selectedText && 'text-muted/70')}>
              {selectedText || defaultChildren || placeholder}
            </span>
          )}
        </AriaSelectValue>
        <ChevronDown
          size={14}
          aria-hidden
          className="shrink-0 text-muted transition-transform duration-200"
        />
      </AriaButton>
      <AriaPopover
        offset={4}
        className={cx(
          'z-[70] w-[var(--trigger-width)] min-w-[140px] overflow-hidden rounded-2xl border border-line bg-panel p-1 shadow-[var(--app-shadow-pop)]',
          'origin-[var(--trigger-anchor-point)] transition duration-150 ease-out',
          'data-[entering]:scale-95 data-[entering]:opacity-0',
          'data-[exiting]:scale-95 data-[exiting]:opacity-0'
        )}
      >
        <AriaListBox items={options} className="max-h-64 overflow-y-auto outline-none">
          {(item) => (
            <AriaListBoxItem
              id={item.id}
              textValue={item.textValue ?? (typeof item.label === 'string' ? item.label : item.id)}
              isDisabled={item.disabled}
              className={(state) =>
                cx(
                  'flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[12px] outline-none transition-colors duration-100',
                  state.isFocused && 'bg-panel-soft',
                  state.isSelected ? 'font-medium text-ink' : 'text-muted',
                  state.isDisabled && 'cursor-not-allowed opacity-45'
                )
              }
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <Check size={12} aria-hidden className="shrink-0 text-brand opacity-0 [[aria-selected=true]_&]:opacity-100" />
            </AriaListBoxItem>
          )}
        </AriaListBox>
      </AriaPopover>
    </AriaSelect>
  )
}
