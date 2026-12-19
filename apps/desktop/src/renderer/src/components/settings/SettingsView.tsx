import appIcon from '../../../../../resources/icons/opswharf.svg'
import { PreferenceBackup } from './PreferenceBackup'
import { AiModelsSection } from './AiModelsSection'
import { notify } from '../../lib/feedback'
import { cx } from '../../lib/cx'
import { applyThemeWithTransition } from '../../lib/theme-transition'
import {
  Check,
  ChevronLeft,
  Download,
  FileCheck2,
  Info,
  Laptop,
  Lock,
  Monitor,
  Moon,
  Palette,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Type
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Radio, RadioGroup } from 'react-aria-components'
import { useAiStore } from '../../stores/ai.store'
import {
  ACCENT_OPTIONS,
  TERMINAL_THEME_OPTIONS,
  useResolvedTheme,
  useSettingsStore,
  type Accent,
  type ThemePreference
} from '../../stores/settings.store'
import { useUiStore } from '../../stores/ui.store'
import { useLayoutStore } from '../../stores/layout.store'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Switch } from '../ui/Switch'

interface AppInfo {
  name: string
  version: string
  platform: string
}

function Section({
  icon,
  title,
  description,
  children
}: {
  icon: ReactNode
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <section className="rounded-[20px] border border-line bg-panel p-2.5 shadow-[var(--app-shadow-card)]">
      <div className="flex items-start gap-3 px-4 pb-3 pt-4">
        <span className="brand-tile h-10 w-10 rounded-xl">{icon}</span>
        <div className="min-w-0 pt-0.5">
          <h2 className="text-section-title text-ink">{title}</h2>
          <p className="mt-0.5 text-[12px] leading-4 text-muted">{description}</p>
        </div>
      </div>
      <div className="flex flex-col gap-0.5 px-2 pb-2">{children}</div>
    </section>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 rounded-2xl px-3.5 py-3 transition-colors duration-150 hover:bg-panel-soft/70">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-ink">{label}</p>
        {hint && <p className="mt-0.5 text-[12px] leading-4 text-muted">{hint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  )
}

export function SettingsView() {
  const resetLayout = useLayoutStore((s) => s.resetLayout)
  const setView = useUiStore((s) => s.setView)

  const theme = useSettingsStore((s) => s.theme)
  const accent = useSettingsStore((s) => s.accent)
  const setAccent = useSettingsStore((s) => s.setAccent)
  const terminalTheme = useSettingsStore((s) => s.terminalTheme)
  const setTerminalTheme = useSettingsStore((s) => s.setTerminalTheme)
  const editorFontSize = useSettingsStore((s) => s.editorFontSize)
  const setEditorFontSize = useSettingsStore((s) => s.setEditorFontSize)
  const editorWrap = useSettingsStore((s) => s.editorWrap)
  const setEditorWrap = useSettingsStore((s) => s.setEditorWrap)
  const resolved = useResolvedTheme()

  const initAi = useAiStore((s) => s.init)

  const setAuditNotice = (message: string | null, kind: 'success' | 'error' = 'success'): void => {
    if (message) notify(message, kind)
  }
  const [info, setInfo] = useState<AppInfo | null>(null)
  const themeControlRef = useRef<HTMLDivElement>(null)
  const themeOriginRef = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    void initAi()
  }, [initAi])

  useEffect(() => {
    let alive = true
    window.api.app
      .getInfo()
      .then((value) => {
        if (alive) setInfo(value)
      })
      .catch(() => {
        if (alive) setInfo(null)
      })
    return () => {
      alive = false
    }
  }, [])

  async function handleExportAudit(): Promise<void> {
    setAuditNotice(null)
    try {
      const result = await window.api.ai.exportAudit()
      setAuditNotice(result.saved ? `已导出审计：${result.path}` : null)
    } catch (error) {
      setAuditNotice(error instanceof Error ? error.message : '导出审计失败', 'error')
    }
  }

  function handleThemeChange(next: string): void {
    const origin = themeOriginRef.current
    themeOriginRef.current = null
    void applyThemeWithTransition(next as ThemePreference, {
      origin,
      element: themeControlRef.current
    })
  }

  return (
    <div className="mx-auto w-full max-w-[880px] px-8 py-8">
      <div className="mb-7 flex items-start justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={() => setView('workbench')}
            className="btn btn-ghost -ml-1.5 mb-2 h-7 px-1.5 text-[12px]"
          >
            <ChevronLeft size={13} />
            返回工作台
          </button>
          <h1 className="text-page-title text-ink">设置</h1>
          <p className="mt-1 text-body-sm text-muted">
            外观、编辑器、AI 与安全策略集中管理。
          </p>
        </div>
        <span className="chip chip-brand mt-8 h-6 px-2.5 text-[12px]">
          {resolved === 'dark' ? '深色' : '浅色'} ·{' '}
          {ACCENT_OPTIONS.find((item) => item.id === accent)?.label}
        </span>
      </div>

      <div className="space-y-4">
        <Section
          icon={<Palette size={15} />}
          title="外观"
          description="主题与强调色会立即生效，并保存在本机。"
        >
          <Row label="主题" hint="浅色适合白天，深色适合夜间与终端场景。">
            <div
              ref={themeControlRef}
              onPointerDownCapture={(event) => {
                themeOriginRef.current = { x: event.clientX, y: event.clientY }
              }}
            >
              <SegmentedControl
                aria-label="主题"
                value={theme}
                onChange={handleThemeChange}
                options={[
                  { id: 'light', label: '浅色', icon: <Sun size={12} /> },
                  { id: 'dark', label: '深色', icon: <Moon size={12} /> },
                  { id: 'system', label: '跟随系统', icon: <Monitor size={12} /> }
                ]}
              />
            </div>
          </Row>

          <Row label="强调色" hint="用于主按钮、选中态与聚焦环。">
            <RadioGroup
              aria-label="强调色"
              value={accent}
              onChange={(value) => setAccent(value as Accent)}
              className="flex items-center gap-1"
            >
              {ACCENT_OPTIONS.map((option) => (
                <Radio
                  key={option.id}
                  value={option.id}
                  aria-label={option.label}
                  className={({ isFocusVisible }) =>
                    cx(
                      'group grid h-8 w-8 cursor-pointer place-items-center rounded-full outline-none',
                      isFocusVisible && 'ring-2 ring-brand/60 ring-offset-2 ring-offset-panel'
                    )
                  }
                >
                  {({ isSelected }) => (
                    <span
                      className="grid h-6 w-6 place-items-center rounded-full transition-transform duration-150 group-data-[hovered]:scale-105"
                      style={{
                        backgroundColor: option.color,
                        boxShadow: isSelected
                          ? `0 0 0 2px var(--app-panel), 0 0 0 4px ${option.color}`
                          : 'inset 0 0 0 1px rgb(0 0 0 / 8%)'
                      }}
                    >
                      {isSelected && (
                        <Check size={12} className="text-white drop-shadow-[0_1px_1px_rgb(0_0_0/25%)]" />
                      )}
                    </span>
                  )}
                </Radio>
              ))}
            </RadioGroup>
          </Row>

          <Row
            label="工作区布局"
            hint="左右栏宽度和 AI 开合状态会保存在本机。"
          >
            <button type="button" className="btn btn-secondary" onClick={resetLayout}>
              恢复默认布局
            </button>
          </Row>
        </Section>

        <PreferenceBackup />

        <Section
          icon={<Type size={15} />}
          title="编辑器与终端"
          description="SQL 编辑器字号、换行与 SSH 终端配色，修改后立即生效。"
        >
          <Row label="字号" hint="12px 紧凑，15px 更易读。">
            <SegmentedControl
              aria-label="编辑器字号"
              size="sm"
              value={String(editorFontSize)}
              onChange={(value) => setEditorFontSize(Number(value))}
              options={[12, 13, 14, 15].map((size) => ({
                id: String(size),
                label: `${size}px`
              }))}
            />
          </Row>

          <Row
            label="SSH 终端配色"
            hint="经典黑保持深色终端；跟随应用随明暗主题切换。"
          >
            <SegmentedControl
              aria-label="SSH 终端配色"
              value={terminalTheme}
              onChange={(value) => setTerminalTheme(value as typeof terminalTheme)}
              options={TERMINAL_THEME_OPTIONS.map((option) => ({
                id: option.id,
                label: option.label
              }))}
            />
          </Row>

          <Row label="自动换行" hint="长 SQL 超出宽度时折行显示。">
            <Switch
              checked={editorWrap}
              onChange={setEditorWrap}
              aria-label="自动换行"
            />
          </Row>

          <div className="mt-1 rounded-2xl bg-panel-soft/60 px-3.5 py-3">
            <p className="mb-1.5 text-[11px] font-medium tracking-[0.02em] text-muted">预览</p>
            <div
              className="overflow-hidden font-mono leading-6"
              style={{ fontSize: `${editorFontSize}px` }}
            >
              <div className={editorWrap ? 'whitespace-pre-wrap break-all' : 'overflow-x-auto whitespace-pre'}>
                <span style={{ color: 'var(--cm-keyword)', fontWeight: 600 }}>SELECT</span>{' '}
                <span style={{ color: 'var(--cm-builtin)' }}>COUNT</span>
                <span style={{ color: 'var(--cm-bracket)' }}>(</span>
                <span style={{ color: 'var(--cm-operator)' }}>*</span>
                <span style={{ color: 'var(--cm-bracket)' }}>)</span>{' '}
                <span style={{ color: 'var(--cm-keyword)', fontWeight: 600 }}>AS</span>{' '}
                <span style={{ color: 'var(--cm-alias)' }}>total</span>
                <span style={{ color: 'var(--cm-punctuation)' }}>,</span>{' '}
                <span style={{ color: 'var(--cm-identifier)' }}>name</span>{' '}
                <span style={{ color: 'var(--cm-keyword)', fontWeight: 600 }}>FROM</span>{' '}
                <span style={{ color: 'var(--cm-quoted-identifier)' }}>`users`</span>{' '}
                <span style={{ color: 'var(--cm-keyword)', fontWeight: 600 }}>WHERE</span>{' '}
                <span style={{ color: 'var(--cm-identifier)' }}>city</span>{' '}
                <span style={{ color: 'var(--cm-operator)' }}>=</span>{' '}
                <span style={{ color: 'var(--cm-string)' }}>&apos;上海&apos;</span>{' '}
                <span style={{ color: 'var(--cm-keyword)', fontWeight: 600 }}>AND</span>{' '}
                <span style={{ color: 'var(--cm-identifier)' }}>active</span>{' '}
                <span style={{ color: 'var(--cm-operator)' }}>=</span>{' '}
                <span style={{ color: 'var(--cm-bool)' }}>TRUE</span>{' '}
                <span style={{ color: 'var(--cm-keyword)', fontWeight: 600 }}>LIMIT</span>{' '}
                <span style={{ color: 'var(--cm-number)' }}>20</span>
                <span style={{ color: 'var(--cm-punctuation)' }}>;</span>{' '}
                <span style={{ color: 'var(--cm-comment)', fontStyle: 'italic' }}>
                  -- 只读查询
                </span>
              </div>
            </div>
          </div>
        </Section>

        <Section
          icon={<Sparkles size={15} />}
          title="AI 助手"
          description="可接入 DeepSeek 与自定义模型 API。密钥保存在本机，使用 AI 时会发送问题与必要上下文。"
        >
          <AiModelsSection />

          <div className="mt-1 flex items-center justify-between gap-3 rounded-2xl bg-panel-soft/60 px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-[12px] font-medium text-ink">AI 审计日志</p>
              <p className="mt-0.5 text-[12px] text-muted">导出工具调用与审批记录，便于留档。</p>
            </div>
            <button
              type="button"
              onClick={() => void handleExportAudit()}
              className="btn btn-secondary h-7 shrink-0 text-[12px]"
            >
              <Download size={12} />
              导出
            </button>
          </div>
        </Section>

        <Section
          icon={<ShieldCheck size={15} />}
          title="安全策略"
          description="以下保护默认开启，避免误操作影响生产环境。"
        >
          <div className="grid gap-2 px-1 pb-1 sm:grid-cols-2">
            {[
              {
                icon: <Lock size={13} />,
                title: '默认只读',
                body: '数据库连接默认只读；允许的查询范围由数据源决定。MySQL / PostgreSQL 写操作需显式开启并确认。'
              },
              {
                icon: <FileCheck2 size={13} />,
                title: '写操作二次确认',
                body: 'INSERT / UPDATE / DELETE 需输入连接名确认，预估影响行数会一并展示。'
              },
              {
                icon: <Terminal size={13} />,
                title: '命令与文件操作边界',
                body: 'Redis 写操作受连接策略与确认约束；AI 文件写入限制在用户主目录。SSH 终端按远端账号权限执行。'
              },
              {
                icon: <Sparkles size={13} />,
                title: 'AI 变更需审批',
                body: 'Agent 的变更操作会弹出审批，60 秒未处理自动拒绝。'
              }
            ].map((item) => (
              <div
                key={item.title}
                className="flex items-start gap-2.5 rounded-2xl bg-panel-soft/60 p-3"
              >
                <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-[9px] bg-panel text-muted shadow-[var(--app-shadow-card)]">
                  {item.icon}
                </span>
                <div className="min-w-0">
                  <p className="text-[12px] font-medium text-ink">{item.title}</p>
                  <p className="mt-0.5 text-[12px] leading-[18px] text-muted">{item.body}</p>
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section
          icon={<Info size={15} />}
          title="关于"
          description="本地直连的 AI 运维工作台。"
        >
          <div className="flex items-center gap-3 rounded-2xl px-3 py-2.5">
            <img src={appIcon} width={40} height={40} alt="" className="shrink-0" draggable={false} />
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-ink">OpsWharf</p>
              <p className="mt-0.5 font-mono text-[12px] text-muted">
                {info ? `v${info.version} · ${info.platform}` : '—'}
              </p>
            </div>
            <span className="chip chip-success ml-auto h-6 px-2.5 text-[12px]">
              <Laptop size={11} />
              本地运行
            </span>
          </div>

          <div className="mt-1 rounded-2xl bg-panel-soft/60 px-3.5 py-3">
            <p className="mb-2 text-[11px] font-medium tracking-[0.02em] text-muted">快捷键</p>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {[
                { keys: 'Ctrl K', label: '打开命令面板' },
                { keys: 'Ctrl ↵', label: '执行编辑器全部 SQL' },
                { keys: 'Esc', label: '关闭面板或 AI 抽屉' },
                { keys: 'Shift ↵', label: 'AI 输入换行' }
              ].map((item) => (
                <div key={item.keys} className="flex items-center justify-between gap-3 text-[12px]">
                  <span className="text-muted">{item.label}</span>
                  <span className="kbd">{item.keys}</span>
                </div>
              ))}
            </div>
          </div>

          <p className="px-3 pb-1 pt-2 text-[12px] leading-5 text-muted">
            连接配置与历史保存在本机。使用 AI 时，你的问题、当前查询与必要上下文会发送至模型服务；连接密码不作为上下文发送。
          </p>
        </Section>
      </div>

      <p className="py-6 text-center text-[12px] text-muted">
        OpsWharf · 本地直连 · {new Date().getFullYear()}
      </p>
    </div>
  )
}
