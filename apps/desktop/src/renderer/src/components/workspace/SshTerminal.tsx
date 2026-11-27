import { useEffect, useRef } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'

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

export function SshTerminal({ token, onReady, onInput, onResize }: SshTerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null)

  const onReadyRef = useRef(onReady)
  const onInputRef = useRef(onInput)
  const onResizeRef = useRef(onResize)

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
      theme: {
        background: '#0e1014',
        foreground: '#e6e9ef',
        cursor: '#0fdc78',
        selectionBackground: 'rgba(15, 220, 120, 0.25)',
        black: '#14171e',
        brightBlack: '#8b93a7'
      }
    })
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
    }
  }, [token])

  return <div ref={containerRef} className="h-full w-full overflow-hidden bg-canvas px-2 py-1" />
}
