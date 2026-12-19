import type { ReactNode } from 'react'
import { Switch as AriaSwitch } from 'react-aria-components'
import { cx } from '../../lib/cx'

export interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  /** 无障碍名称（无可见 label 时必填）。 */
  'aria-label'?: string
  id?: string
  className?: string
  children?: ReactNode
}

/**
 * BoardUI 风格开关：React Aria Switch（原生 toggle 语义、空格/回车切换、
 * 焦点环）；开启态为品牌渐变轨道 + 顶部高光 + 滑块内嵌浮雕小圆。
 */
export function Switch({ checked, onChange, disabled, className, children, ...aria }: SwitchProps) {
  return (
    <AriaSwitch
      isSelected={checked}
      onChange={onChange}
      isDisabled={disabled}
      aria-label={aria['aria-label']}
      id={aria.id}
      className={(state) =>
        cx(
          'group inline-flex shrink-0 items-center gap-2 select-none outline-none',
          state.isDisabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
          className
        )
      }
    >
      {(state) => (
        <>
          <span
            aria-hidden
            className={cx(
              'relative block h-5 w-9 shrink-0 rounded-full transition-[background-color,background-image,box-shadow] duration-200 ease',
              !state.isSelected && 'bg-[var(--app-line-strong)]',
              state.isFocusVisible && 'ring-2 ring-brand/60 ring-offset-2 ring-offset-panel'
            )}
            style={
              state.isSelected
                ? { backgroundImage: 'var(--app-brand-gradient)', boxShadow: 'var(--app-shadow-switch-on)' }
                : undefined
            }
          >
            <span
              className={cx(
                'absolute left-0.5 top-0.5 grid h-4 w-4 place-items-center rounded-full',
                'shadow-[0_2px_3px_0_rgb(0_0_0/10%),0_0.5px_0_0_rgb(0_0_0/6%)]',
                'transition-transform duration-200 ease',
                state.isSelected ? 'translate-x-4' : 'translate-x-0'
              )}
              style={{
                backgroundImage: 'linear-gradient(180deg, #ffffff 43%, #f5f5f6 100%)'
              }}
            >
              <span
                className={cx(
                  'block h-[6px] w-[6px] rounded-full border transition-colors duration-200',
                  state.isSelected
                    ? 'border-transparent'
                    : 'border-[color-mix(in_oklab,var(--app-line-strong)_60%,transparent)] bg-white'
                )}
                style={state.isSelected ? { background: 'var(--app-brand)' } : undefined}
              />
            </span>
          </span>
          {children ? <span className="text-[12px] text-ink">{children}</span> : null}
        </>
      )}
    </AriaSwitch>
  )
}
