import { useEffect } from 'react'
import { useUiStore } from '../stores/ui.store'

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'

/** 统一处理现有弹窗的焦点与顶层 Escape，避免各页面的窗口监听相互穿透。 */
export function useModalFocus(): void {
  useEffect(() => {
    const stack: { root: HTMLElement; previous: HTMLElement | null }[] = []
    let frame = 0
    const visible = (node: HTMLElement): boolean => node.getClientRects().length > 0
    const roots = (): HTMLElement[] => {
      const backdrops = [...document.querySelectorAll<HTMLElement>('.dialog-backdrop')].filter(visible)
      const dialogs = backdrops.map((node) => node.querySelector<HTMLElement>('[aria-modal="true"]') ?? node.querySelector<HTMLElement>('.dialog-panel') ?? node)
      if (useUiStore.getState().paletteOpen) {
        const palette = document.querySelector<HTMLElement>('[aria-label="命令面板"][role="dialog"]')
        if (palette) dialogs.push(palette)
      }
      return dialogs.sort((a, b) => Number(a.hasAttribute('data-confirm-dialog')) - Number(b.hasAttribute('data-confirm-dialog')))
    }
    const synchronize = (): void => {
      const current = roots()
      while (stack.length && !current.includes(stack[stack.length - 1].root)) {
        const closed = stack.pop()
        if (closed?.previous?.isConnected) closed.previous.focus({ preventScroll: true })
      }
      const root = current[current.length - 1]
      if (!root || stack.some((entry) => entry.root === root)) return
      const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
      stack.push({ root, previous })
      if (!root.hasAttribute('role')) root.setAttribute('role', 'dialog')
      root.setAttribute('aria-modal', 'true')
      if (!root.hasAttribute('aria-label') && !root.hasAttribute('aria-labelledby')) root.setAttribute('aria-label', root.querySelector('h2,h3')?.textContent?.trim() || '操作对话框')
      frame = requestAnimationFrame(() => {
        if (!root.isConnected) return
        const first = root.querySelector<HTMLElement>('[data-autofocus]') ?? [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].find(visible)
        first?.focus({ preventScroll: true })
      })
    }
    const observer = new MutationObserver(synchronize)
    observer.observe(document.body, { childList: true, subtree: true })
    synchronize()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return
      const root = roots().at(-1)
      if (!root) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (root.getAttribute('aria-label') === '命令面板') {
          useUiStore.getState().closePalette()
          return
        }
        const buttons = [...root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].filter(visible)
        const close = root.querySelector<HTMLButtonElement>('[data-dialog-close]:not(:disabled)') ?? buttons.find((button) => button.getAttribute('aria-label')?.startsWith('关闭')) ?? buttons.find((button) => /^(取消|继续编辑|返回)$/.test(button.textContent?.trim() ?? ''))
        close?.click()
      } else if (event.key === 'Tab') {
        const elements = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible)
        const first = elements[0]
        const last = elements.at(-1)
        if (!first) { event.preventDefault(); return }
        if (!root.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) {
          event.preventDefault(); first.focus()
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault(); last?.focus()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => { observer.disconnect(); cancelAnimationFrame(frame); window.removeEventListener('keydown', onKeyDown, true) }
  }, [])
}
