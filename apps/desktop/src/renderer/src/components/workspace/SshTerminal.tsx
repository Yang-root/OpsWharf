import { useEffect, useRef, useState } from 'react'
import { FitAddon } from '@xterm/addon-fit'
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
      fontSize: 12,
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, ui-monospace, monospace',
      cursorBlink: true,
      allowProposedApi: true,
      theme: TERMINAL_THEMES[themeRef.current]
    })
    termRef.current = term

    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(container)

    try {
      fit.fit()
    } catch {
      // 容器尚未布局时忽略，ResizeObserver 会再触发
    }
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
      if (term.cols > 0 && term.rows > 0) onResizeRef.current(term.cols, term.rows)
    })
    observer.observe(container)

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
