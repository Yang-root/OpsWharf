import { useEffect, useRef } from 'react'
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
    <div
      ref={containerRef}
      className="h-full w-full overflow-hidden px-3 py-2"
      style={{ backgroundColor: palette.background }}
    />
  )
}
