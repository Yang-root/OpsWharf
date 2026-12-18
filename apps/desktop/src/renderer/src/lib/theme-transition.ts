import { flushSync } from 'react-dom'
import {
  applyAppearance,
  resolveTheme,
  syncTitleBarTheme,
  useSettingsStore,
  type Accent,
  type ThemePreference
} from '../stores/settings.store'

type ThemeTransitionOrigin = { x: number; y: number }

type ViewTransition = {
  ready: Promise<void>
  finished: Promise<void>
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => ViewTransition
}

const TRANSITION_DURATION = 760
/** cubic-bezier 四个控制点，同时用于 CSS 缓动字符串与反求窗口按钮变色时机 */
const EASING_BEZIER = [0.16, 1, 0.3, 1] as const
const TRANSITION_EASING = `cubic-bezier(${EASING_BEZIER.join(', ')})`
const STYLE_ID = 'opswharf-theme-transition-style'
/** 遮罩瓦片边长 = radius × MASK_SPAN；实测圆形波前的半透明边缘中段约以 radius × 缓动进度 向外推进 */
const MASK_SPAN = 2.5
const REVEAL_REACH = 1
/** Windows 右上角原生窗口按钮浮层（最小化 / 最大化 / 关闭）的估算尺寸 */
const CAPTION_WIDTH = 138
const CAPTION_HEIGHT = 32
let running = false

function cubicBezierAt(t: number, p1: number, p2: number): number {
  const u = 1 - t
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t
}

/** 已知缓动输出进度，反求对应的时间进度（与 CSS cubic-bezier 的缓动方向一致）。 */
function easedTimeFraction(progress: number): number {
  const [, y1, , y2] = EASING_BEZIER
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2
    if (cubicBezierAt(mid, y1, y2) < progress) lo = mid
    else hi = mid
  }
  return cubicBezierAt((lo + hi) / 2, EASING_BEZIER[0], EASING_BEZIER[2])
}

/**
 * 圆形扩散波扫到右上角窗口按钮浮层的时刻（ms）。
 * titleBarOverlay 由系统原生绘制、不参与 View Transition，早于扩散波切换会让右上角先变色。
 */
function titleBarRevealDelay(x: number, y: number, radius: number, duration: number): number {
  const nearestX = Math.min(Math.max(x, window.innerWidth - CAPTION_WIDTH), window.innerWidth)
  const nearestY = Math.min(Math.max(y, 0), CAPTION_HEIGHT)
  const distance = Math.hypot(nearestX - x, nearestY - y)
  const progress = Math.min(Math.max(distance / (radius * REVEAL_REACH), 0), 1)
  return Math.round(easedTimeFraction(progress) * duration)
}

function blurCircleMask(): string {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
    '<defs><filter id="blur" x="-50%" y="-50%" width="200%" height="200%">',
    '<feGaussianBlur stdDeviation="2" /></filter></defs>',
    '<circle cx="50" cy="50" r="42" fill="white" filter="url(#blur)" />',
    '</svg>'
  ].join('')
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

function installTransitionStyle(x: number, y: number, radius: number, duration: number): HTMLStyleElement {
  document.getElementById(STYLE_ID)?.remove()
  const mask = blurCircleMask()
  const size = radius * MASK_SPAN
  const left = x - size / 2
  const top = y - size / 2
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = `
    ::view-transition-new(root) {
      -webkit-mask-image: ${mask};
      mask-image: ${mask};
      -webkit-mask-repeat: no-repeat;
      mask-repeat: no-repeat;
      animation: opswharf-theme-mask-reveal ${duration}ms ${TRANSITION_EASING} both;
      will-change: -webkit-mask-size, -webkit-mask-position, mask-size, mask-position;
    }
    @keyframes opswharf-theme-mask-reveal {
      from {
        -webkit-mask-position: ${x}px ${y}px;
        mask-position: ${x}px ${y}px;
        -webkit-mask-size: 0px 0px;
        mask-size: 0px 0px;
      }
      to {
        -webkit-mask-position: ${left}px ${top}px;
        mask-position: ${left}px ${top}px;
        -webkit-mask-size: ${size}px ${size}px;
        mask-size: ${size}px ${size}px;
      }
    }
  `
  document.head.appendChild(style)
  return style
}

function fallbackOrigin(origin: ThemeTransitionOrigin | null | undefined, element: HTMLElement | null | undefined): ThemeTransitionOrigin {
  if (origin) return origin
  if (element) {
    const rect = element.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 }
}

/**
 * 切换主题并从点击原点做圆形扩散过渡（BoardUI ThemeToggle 同款 View Transition 方案）。
 * 不支持 View Transition 或用户开启减少动效时，直接切换。
 */
export async function applyThemeWithTransition(
  theme: ThemePreference,
  options: {
    origin?: ThemeTransitionOrigin | null
    element?: HTMLElement | null
    duration?: number
  } = {}
): Promise<void> {
  if (typeof document === 'undefined') return
  const accent: Accent = useSettingsStore.getState().accent
  const resolved = resolveTheme(theme)
  const current = document.documentElement.dataset.theme
  const duration = options.duration ?? TRANSITION_DURATION
  const transitionDocument = document as ViewTransitionDocument
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  if (resolved === current) {
    applyAppearance(theme, accent)
    useSettingsStore.setState({ theme })
    return
  }

  if (!transitionDocument.startViewTransition || reduceMotion) {
    applyAppearance(theme, accent)
    useSettingsStore.setState({ theme })
    return
  }
  if (running) return

  const raw = fallbackOrigin(options.origin, options.element)
  const x = Math.min(Math.max(raw.x, 0), window.innerWidth)
  const y = Math.min(Math.max(raw.y, 0), window.innerHeight)
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))

  running = true
  document.documentElement.classList.add('theme-transitioning')
  const style = installTransitionStyle(x, y, radius, duration)
  let titleBarTimer: number | undefined
  try {
    const transition = transitionDocument.startViewTransition(() => {
      flushSync(() => {
        applyAppearance(theme, accent)
        useSettingsStore.setState({ theme })
      })
    })
    await transition.ready
    titleBarTimer = window.setTimeout(() => syncTitleBarTheme(resolved), titleBarRevealDelay(x, y, radius, duration))
    await transition.finished
  } catch {
    if (document.documentElement.dataset.theme !== resolved) {
      applyAppearance(theme, accent)
      useSettingsStore.setState({ theme })
    }
  } finally {
    if (titleBarTimer !== undefined) window.clearTimeout(titleBarTimer)
    style.remove()
    document.documentElement.classList.remove('theme-transitioning')
    running = false
    // 兜底：无论动画成功、被跳过还是提前中断，都在结束后把窗口按钮浮层配色对齐到目标主题
    syncTitleBarTheme(resolved)
  }
}
