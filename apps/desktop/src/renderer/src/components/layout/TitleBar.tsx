import appIcon from '../../../../../resources/icons/opswharf.svg'
import { useUiStore } from '../../stores/ui.store'
import { navigation } from './navigation'

const SECTION_LABELS: Record<string, string> = {
  connections: '连接管理',
  workflow: '任务编排',
  manual: '处理手册',
  topology: '服务拓扑',
  links: '资源依赖'
}

const IS_WINDOWS = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)

/**
 * 自绘窗口抬头（Windows：titleBarStyle hidden + titleBarOverlay）：
 * - 整条为可拖动区域；原生最小化 / 最大化 / 关闭按钮由系统浮层绘制在右侧
 * - 通过 env(titlebar-area-*) 精确留出窗口按钮位置，避免内容被遮挡
 */
export function TitleBar() {
  // 仅 Windows 启用了无边框标题栏；其他平台保留系统标题栏，避免出现两条抬头
  if (!IS_WINDOWS) return null
  const view = useUiStore((s) => s.view)
  const destination = useUiStore((s) => s.destination)
  const label = navigation.find((row) => row[0] === view)?.[1] ?? '工作台'
  const section = destination ? SECTION_LABELS[destination.section] : null

  return (
    <header
      className="app-drag flex h-8 shrink-0 select-none items-center gap-2 pl-3.5 text-[12px] leading-none"
      style={{
        paddingRight:
          'calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 10px)'
      }}
    >
      <img src={appIcon} width={16} height={16} alt="" draggable={false} className="shrink-0" />
      <span className="font-semibold tracking-[-0.01em] text-ink/85">OpsWharf</span>
      <span className="text-muted/40" aria-hidden>
        /
      </span>
      <span className="truncate text-muted">{section ? `${label} · ${section}` : label}</span>
    </header>
  )
}