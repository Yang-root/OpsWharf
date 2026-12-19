import { useEffect, useRef, useState } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useResolvedTheme, useSettingsStore } from '../../stores/settings.store'

export interface SshTerminalHandle {
  write: (text: string) => void
  focus: () => void
  fit: () => void
  getSize: () => { cols: number; rows: number }
}

interface SshTerminalProps {
  token: string
  onReady: (handle: SshTerminalHandle) => void
  onInput: (data: string) => void
  onResize: (cols: number, rows: number) => void
}

const TERMINAL_FONT_SIZE_DEFAULT = 12
const TERMINAL_FONT_SIZE_MIN = 8
const TERMINAL_FONT_SIZE_MAX = 28
// 同一会话内各终端共享缩放结果，切换标签后保持字号
let preferredTerminalFontSize = TERMINAL_FONT_SIZE_DEFAULT

const TERMINAL_THEMES: Record<'black' | 'light' | 'dark', Record<string, string>> = {
  black: {
    background: '#0b0d12',
    foreground: '#e8ebf2',
    cursor: '#818cf8',
    cursorAccent: '#0b0d12',
    selectionBackground: 'rgba(129, 140, 248, 0.30)',
    black: '#0b0d12',
    red: '#f87171',
    green: '#34d399',
    yellow: '#fbbf24',
    blue: '#60a5fa',
    magenta: '#a78bfa',
    cyan: '#2dd4bf',
    white: '#e8ebf2',
    brightBlack: '#8b93a5',
    brightRed: '#fca5a5',
    brightGreen: '#6ee7b7',
    brightYellow: '#fcd34d',
    brightBlue: '#93c5fd',
    brightMagenta: '#c4b5fd',
    brightCyan: '#5eead4',
    brightWhite: '#ffffff'
  },
  light: {
    background: '#ffffff',
    foreground: '#1f2430',
    cursor: '#4f46e5',
    cursorAccent: '#ffffff',
    selectionBackground: 'rgba(79, 70, 229, 0.18)',
    black: '#1f2430',
    red: '#dc2626',
    green: '#15803d',
    yellow: '#b45309',
    blue: '#2563eb',
    magenta: '#7c3aed',
    cyan: '#0d9488',
    white: '#e7e9ee',
    brightBlack: '#6d7484',
    brightRed: '#ef4444',
    brightGreen: '#16a34a',
    brightYellow: '#d97706',
    brightBlue: '#3b82f6',
    brightMagenta: '#8b5cf6',
    brightCyan: '#14b8a6',
    brightWhite: '#171a20'
  },
  dark: {
    background: '#14171d',
    foreground: '#e9ebf1',
    cursor: '#818cf8',
    cursorAccent: '#14171d',
    selectionBackground: 'rgba(129, 140, 248, 0.28)',
    black: '#14171d',
    red: '#f87171',
    green: '#34d399',
    yellow: '#fbbf24',
    blue: '#60a5fa',
    magenta: '#a78bfa',
    cyan: '#2dd4bf',
    white: '#e9ebf1',
    brightBlack: '#8b93a5',
    brightRed: '#fca5a5',
    brightGreen: '#6ee7b7',
    brightYellow: '#fcd34d',
    brightBlue: '#93c5fd',
    brightMagenta: '#c4b5fd',
    brightCyan: '#5eead4',
    brightWhite: '#ffffff'
  }
}

export function SshTerminal({ token, onReady, onInput, onResize }: SshTerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; hasSelection: boolean } | null>(null)
  const resolved = useResolvedTheme()
  const terminalTheme = useSettingsStore((s) => s.terminalTheme)
  const paletteKey: 'black' | 'light' | 'dark' =
    terminalTheme === 'black' ? 'black' : resolved
  const palette = TERMINAL_THEMES[paletteKey]

  const onReadyRef = useRef(onReady)
  const onInputRef = useRef(onInput)
  const onResizeRef = useRef(onResize)
  const themeRef = useRef<'black' | 'light' | 'dark'>(paletteKey)
  themeRef.current = paletteKey

  useEffect(() => {
    onReadyRef.current = onReady
    onInputRef.current = onInput
    onResizeRef.current = onResize
  })

  useEffect(() => {
    if (!menu) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menu])

  function copySelection(): void {
    const selection = termRef.current?.getSelection()
    if (!selection) return
    void navigator.clipboard.writeText(selection).catch(() => {})
  }

  // 走 term.paste：经 onData 进入 SSH 输入链路，并自动处理 bracketed paste
  async function pasteClipboard(): Promise<void> {
    const term = termRef.current
    if (!term) return
    try {
      const text = await navigator.clipboard.readText()
      if (!text) return
      term.paste(text)
      term.focus()
    } catch {
      // 剪贴板不可读时不影响终端
    }
  }

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const term = new Terminal({
      scrollback: 5000,
      fontSize: preferredTerminalFontSize,
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, ui-monospace, monospace',
      cursorBlink: true,
      allowProposedApi: true,
      theme: TERMINAL_THEMES[themeRef.current]
    })
    termRef.current = term

    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(container)

    // WebGL 渲染器把整屏绘制在 canvas 纹理上，字号变更 / 重排速度明显快于 DOM 渲染器
    let webglAttempted = false
    let webglActive = false
    const ensureWebgl = (): void => {
      if (webglAttempted || webglActive) return
      if (container.clientWidth <= 0 || container.clientHeight <= 0) return
      webglAttempted = true
      try {
        const addon = new WebglAddon()
        addon.onContextLoss(() => {
          webglActive = false
          addon.dispose()
        })
        term.loadAddon(addon)
        webglActive = true
      } catch {
        webglActive = false
      }
    }

    try {
      fit.fit()
    } catch {
      // 容器尚未布局时忽略，ResizeObserver 会再触发
    }
    ensureWebgl()
    term.refresh(0, Math.max(0, term.rows - 1))
    term.focus()

    const offData = window.api.ssh.onData((event) => {
      if (event.token === token) term.write(event.data)
    })

    const inputDisposable = term.onData((data) => onInputRef.current(data))

    // 复制粘贴：有选区时 Ctrl+C 复制（无选区保持 SIGINT）；Ctrl/Shift+Insert 同理
    // 必须 preventDefault：Chromium 原生 paste 会再触发 xterm 的粘贴，导致内容重复
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      const key = event.key.toLowerCase()
      if (event.ctrlKey && !event.altKey) {
        if ((key === 'c' || key === 'insert') && term.hasSelection()) {
          event.preventDefault()
          copySelection()
          return false
        }
        if (key === 'v') {
          event.preventDefault()
          void pasteClipboard()
          return false
        }
      }
      if (event.shiftKey && key === 'insert') {
        event.preventDefault()
        void pasteClipboard()
        return false
      }
      return true
    })

    const observer = new ResizeObserver(() => {
      try {
        fit.fit()
      } catch {
        return
      }
      ensureWebgl()
      if (term.cols > 0 && term.rows > 0) onResizeRef.current(term.cols, term.rows)
    })
    observer.observe(container)

    // Ctrl + 滚轮缩放终端字号：
    // WebGL 渲染下按帧合并后直接提交字号，缩放与滚轮同步且文字保持清晰；
    // 若设备不支持 WebGL（回退 DOM 渲染），则先用 CSS transform 即时缩放，停顿后再一次性重排。
    const xtermElement = term.element
    let appliedFontSize = preferredTerminalFontSize
    let targetFontSize = appliedFontSize
    let wheelRemainder = 0
    let zoomFrame = 0
    let commitTimer = 0
    let resizeTimer = 0

    const notifyResize = (immediate = false): void => {
      if (resizeTimer) window.clearTimeout(resizeTimer)
      if (immediate) {
        resizeTimer = 0
        if (term.cols > 0 && term.rows > 0) onResizeRef.current(term.cols, term.rows)
        return
      }
      resizeTimer = window.setTimeout(() => {
        resizeTimer = 0
        if (term.cols > 0 && term.rows > 0) onResizeRef.current(term.cols, term.rows)
      }, 120)
    }

    const applyFontSize = (next: number): void => {
      if (next === appliedFontSize) return
      appliedFontSize = next
      preferredTerminalFontSize = next
      term.options.fontSize = next
      try {
        fit.fit()
      } catch {
        // 容器尚未布局时忽略，后续 ResizeObserver 会再适配
      }
      notifyResize()
    }

    const resetVisualScale = (): void => {
      if (!xtermElement) return
      xtermElement.style.transform = ''
      xtermElement.style.transformOrigin = ''
      xtermElement.style.willChange = ''
    }

    const applyVisualScale = (): void => {
      if (!xtermElement) return
      const scale = targetFontSize / appliedFontSize
      if (Math.abs(scale - 1) < 0.001) {
        resetVisualScale()
        return
      }
      xtermElement.style.transformOrigin = '0 0'
      xtermElement.style.willChange = 'transform'
      xtermElement.style.transform = `scale(${scale.toFixed(4)})`
    }

    const applyZoomFrame = (): void => {
      zoomFrame = 0
      if (webglActive) {
        applyFontSize(targetFontSize)
        return
      }
      applyVisualScale()
    }

    const commitFallbackZoom = (): void => {
      commitTimer = 0
      if (!webglActive && targetFontSize !== appliedFontSize) {
        resetVisualScale()
        applyFontSize(targetFontSize)
        if (resizeTimer) {
          window.clearTimeout(resizeTimer)
          resizeTimer = 0
        }
        if (term.cols > 0 && term.rows > 0) onResizeRef.current(term.cols, term.rows)
      } else {
        resetVisualScale()
      }
    }

    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) return
      event.preventDefault()
      event.stopPropagation()
      const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 320 : 1
      const delta = event.deltaY * unit
      if (!delta) return
      const absDelta = Math.abs(delta)
      let steps = 0
      if (absDelta >= 50) {
        // 普通鼠标一格滚轮（约 80–120px）立即缩放 1px；快速滚动按滚轮格数等比缩放
        steps = Math.max(1, Math.round(absDelta / 100)) * Math.sign(delta)
        wheelRemainder = 0
      } else {
        // 触控板 / 高精度滚轮的小增量先累积，避免缩放抖动
        wheelRemainder += delta
        const accumulated = Math.trunc(Math.abs(wheelRemainder) / 50)
        if (!accumulated) return
        steps = accumulated * Math.sign(wheelRemainder)
        wheelRemainder -= steps * 50
      }
      const next = Math.min(
        TERMINAL_FONT_SIZE_MAX,
        Math.max(TERMINAL_FONT_SIZE_MIN, targetFontSize - steps)
      )
      if (next === targetFontSize) return
      targetFontSize = next
      preferredTerminalFontSize = next
      if (!zoomFrame) zoomFrame = window.requestAnimationFrame(applyZoomFrame)
      if (!webglActive) {
        if (commitTimer) window.clearTimeout(commitTimer)
        commitTimer = window.setTimeout(commitFallbackZoom, 140)
      }
      if (!container.contains(document.activeElement)) term.focus()
    }
    container.addEventListener('wheel', onWheel, { passive: false, capture: true })

    onReadyRef.current({
      write: (text) => term.write(text),
      focus: () => term.focus(),
      fit: () => {
        try {
          fit.fit()
        } catch {
          // 忽略隐藏状态下的尺寸计算
        }
      },
      getSize: () => ({ cols: term.cols || 80, rows: term.rows || 24 })
    })

    return () => {
      container.removeEventListener('wheel', onWheel, true)
      if (zoomFrame) window.cancelAnimationFrame(zoomFrame)
      if (commitTimer) window.clearTimeout(commitTimer)
      if (resizeTimer) {
        window.clearTimeout(resizeTimer)
        if (term.cols > 0 && term.rows > 0) onResizeRef.current(term.cols, term.rows)
      }
      resetVisualScale()
      observer.disconnect()
      inputDisposable.dispose()
      offData()
      term.dispose()
      termRef.current = null
    }
  }, [token])

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = TERMINAL_THEMES[paletteKey]
  }, [paletteKey])

  return (
    <div className="relative h-full w-full">
      <div
        ref={containerRef}
        className="h-full w-full overflow-hidden px-3 py-2"
        style={{ backgroundColor: palette.background }}
        onContextMenu={(event) => {
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          setMenu({
            x: Math.max(0, Math.min(event.clientX - rect.left, rect.width - 128)),
            y: Math.max(0, Math.min(event.clientY - rect.top, rect.height - 112)),
            hasSelection: termRef.current?.hasSelection() ?? false
          })
        }}
      />
      {menu ? (
        <>
          <div
            className="fixed inset-0 z-40"
            onMouseDown={() => setMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault()
              setMenu(null)
            }}
          />
          <div
            role="menu"
            aria-label="终端操作"
            className="absolute z-50 w-[128px] rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-1 text-[12px] text-ink shadow-[var(--app-shadow-pop)]"
            style={{ left: menu.x, top: menu.y }}
          >
            <button
              type="button"
              role="menuitem"
              disabled={!menu.hasSelection}
              onClick={() => {
                copySelection()
                setMenu(null)
                termRef.current?.focus()
              }}
              className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left hover:bg-panel-soft disabled:opacity-40 disabled:hover:bg-transparent"
            >
              复制
              <span className="text-muted">Ctrl+C</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void pasteClipboard()
                setMenu(null)
              }}
              className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left hover:bg-panel-soft"
            >
              粘贴
              <span className="text-muted">Ctrl+V</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                termRef.current?.selectAll()
                setMenu(null)
                termRef.current?.focus()
              }}
              className="w-full rounded-md px-2 py-1.5 text-left hover:bg-panel-soft"
            >
              全选
            </button>
          </div>
        </>
      ) : null}
    </div>
  )
}
