import { notify } from '../../lib/feedback'
import {
  Check,
  ChevronLeft,
  Download,
  FileCheck2,
  Info,
  KeyRound,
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
import { useEffect, useState, type ReactNode } from 'react'
import { useAiStore } from '../../stores/ai.store'
import {
  ACCENT_OPTIONS,
  TERMINAL_THEME_OPTIONS,
  useResolvedTheme,
  useSettingsStore,
  type ThemePreference
} from '../../stores/settings.store'
import { useUiStore } from '../../stores/ui.store'
import { confirmAction } from '../../lib/feedback'
import { useLayoutStore } from '../../stores/layout.store'

interface AppInfo {
  name: string
  version: string
  platform: string
}

const THEME_OPTIONS: { id: ThemePreference; label: string; icon: typeof Sun }[] = [
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
  { id: 'system', label: '跟随系统', icon: Monitor }
]

const AI_STATE_LABEL: Record<string, string> = {
  ready: '已就绪',
  starting: '启动中',
  stopped: '已停止',
  error: '异常'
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
    <section className="overflow-hidden rounded-xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
      <div className="flex items-start gap-3 border-b border-line px-5 py-4">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-panel-soft text-muted">
          {icon}
        </span>
        <div className="min-w-0">
          <h2 className="text-[14px] font-semibold text-ink">{title}</h2>
          <p className="mt-0.5 text-[12px] text-muted">{description}</p>
        </div>
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-2.5">
      <div className="min-w-0">
        <p className="text-[12px] text-ink">{label}</p>
        {hint && <p className="mt-0.5 text-[12px] leading-4 text-muted">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function SettingsView() {
  const resetLayout = useLayoutStore((s) => s.resetLayout)
  const setView = useUiStore((s) => s.setView)

  const theme = useSettingsStore((s) => s.theme)
  const setTheme = useSettingsStore((s) => s.setTheme)
  const accent = useSettingsStore((s) => s.accent)
  const setAccent = useSettingsStore((s) => s.setAccent)
  const terminalTheme = useSettingsStore((s) => s.terminalTheme)
  const setTerminalTheme = useSettingsStore((s) => s.setTerminalTheme)
  const editorFontSize = useSettingsStore((s) => s.editorFontSize)
  const setEditorFontSize = useSettingsStore((s) => s.setEditorFontSize)
  const editorWrap = useSettingsStore((s) => s.editorWrap)
  const setEditorWrap = useSettingsStore((s) => s.setEditorWrap)
  const resolved = useResolvedTheme()

  const aiStatus = useAiStore((s) => s.status)
  const aiStarting = useAiStore((s) => s.starting)
  const aiError = useAiStore((s) => s.error)
  const initAi = useAiStore((s) => s.init)
  const refreshAi = useAiStore((s) => s.refresh)
  const setApiKey = useAiStore((s) => s.setApiKey)

  const [apiKey, setApiKeyInput] = useState('')
  const [keyNotice, setKeyNotice] = useState<string | null>(null)
  const setAuditNotice = (message: string | null, kind: 'success' | 'error' = 'success'): void => { if (message) notify(message, kind) }
  const [info, setInfo] = useState<AppInfo | null>(null)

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

  async function handleSaveKey(): Promise<void> {
    if (!apiKey.trim() || aiStarting) return
    if (aiStatus?.configured && !await confirmAction({ title: '更新密钥并重启 AI？', message: '更新后将清空本地对话历史并重启 AI 引擎。连接配置和查询标签不受影响。', confirmLabel: '更新密钥并重启', cancelLabel: '保留当前密钥' })) return
    setKeyNotice(null)
    await setApiKey(apiKey)
    if (!useAiStore.getState().error) {
      setApiKeyInput('')
      setKeyNotice('已保存，AI 引擎已按新 Key 重新启动')
    }
  }

  async function handleExportAudit(): Promise<void> {
    setAuditNotice(null)
    try {
      const result = await window.api.ai.exportAudit()
      setAuditNotice(result.saved ? `已导出审计：${result.path}` : null)
    } catch (error) {
      setAuditNotice(error instanceof Error ? error.message : '导出审计失败', 'error')
    }
  }

  return (
    <div className="mx-auto w-full max-w-[880px] px-8 py-8">
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={() => setView('workbench')}
            className="btn btn-ghost -ml-1.5 mb-2 h-7 px-1.5 text-[12px]"
          >
            <ChevronLeft size={13} />
            返回工作台
          </button>
          <h1 className="text-[18px] font-semibold tracking-tight text-ink">设置</h1>
          <p className="mt-1 text-[12px] text-muted">外观、编辑器、AI 与安全策略集中管理。</p>
        </div>
        <span className="chip mt-8">
          {resolved === 'dark' ? '深色' : '浅色'} · {ACCENT_OPTIONS.find((item) => item.id === accent)?.label}
        </span>
      </div>

      <div className="space-y-4">
        <Section
          icon={<Palette size={15} />}
          title="外观"
          description="主题与强调色会立即生效，并保存在本机。"
        >
          <Row label="主题" hint="浅色适合白天，深色适合夜间与终端场景。">
            <div className="segmented">
              {THEME_OPTIONS.map((option) => {
                const Icon = option.icon
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setTheme(option.id)}
                    className={`segmented-item ${theme === option.id ? 'is-active' : ''}`}
                  >
                    <Icon size={12} />
                    {option.label}
                  </button>
                )
              })}
            </div>
          </Row>
          <div className="my-2 h-px bg-line" />
          <Row label="工作区布局" hint="左右栏宽度和 AI 开合状态会保存在本机。"><button type="button" className="btn btn-secondary" onClick={resetLayout}>恢复默认布局</button></Row>

          <div className="my-2 h-px bg-line" />

          <Row label="强调色" hint="用于主按钮、选中态与聚焦环。">
            <div className="flex items-center gap-2">
              {ACCENT_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setAccent(option.id)}
                  title={option.label}
                  aria-label={`强调色：${option.label}`}
                  className={`grid h-6 w-6 place-items-center rounded-full transition-transform hover:scale-110 ${
                    accent === option.id
                      ? 'ring-2 ring-offset-2 ring-offset-panel'
                      : 'ring-1 ring-black/5'
                  }`}
                  style={{
                    backgroundColor: option.color,
                    boxShadow:
                      accent === option.id
                        ? `0 0 0 2px var(--app-panel), 0 0 0 4px ${option.color}`
                        : undefined
                  }}
                >
                  {accent === option.id && <Check size={12} className="text-white" />}
                </button>
              ))}
            </div>
          </Row>
        </Section>

        <Section
          icon={<Type size={15} />}
          title="编辑器与终端"
          description="SQL 编辑器字号、换行与 SSH 终端配色，修改后立即生效。"
        >
          <Row label="字号" hint="12px 紧凑，15px 更易读。">
            <div className="segmented">
              {[12, 13, 14, 15].map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setEditorFontSize(size)}
                  className={`segmented-item ${editorFontSize === size ? 'is-active' : ''}`}
                >
                  {size}px
                </button>
              ))}
            </div>
          </Row>

          <div className="my-2 h-px bg-line" />

          <Row
            label="SSH 终端配色"
            hint="经典黑保持深色终端；跟随应用随明暗主题切换。"
          >
            <div className="segmented">
              {TERMINAL_THEME_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setTerminalTheme(option.id)}
                  className={`segmented-item ${terminalTheme === option.id ? 'is-active' : ''}`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </Row>

          <div className="my-2 h-px bg-line" />

          <Row label="自动换行" hint="长 SQL 超出宽度时折行显示。">
            <button
              type="button"
              role="switch"
              aria-checked={editorWrap}
              onClick={() => setEditorWrap(!editorWrap)}
              className={`relative h-5 w-9 rounded-full transition-colors ${
                editorWrap ? 'bg-brand' : 'bg-line-strong'
              }`}
            >
              <span
                className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${
                  editorWrap ? 'left-[18px]' : 'left-0.5'
                }`}
              />
            </button>
          </Row>

          <div className="mt-2">
            <p className="mb-1.5 text-[12px] font-medium text-muted">预览</p>
            <div
              className="overflow-hidden rounded-lg border border-line bg-panel-soft/60 px-3 py-2.5 font-mono leading-6"
              style={{ fontSize: `${editorFontSize}px` }}
            >
              <div className={editorWrap ? 'whitespace-pre-wrap break-all' : 'overflow-x-auto whitespace-pre'}>
                <span style={{ color: 'var(--cm-keyword)' }}>SELECT</span>{' '}
                <span style={{ color: 'var(--app-ink)' }}>id, name, email</span>{' '}
                <span style={{ color: 'var(--cm-keyword)' }}>FROM</span>{' '}
                <span style={{ color: 'var(--cm-type)' }}>users</span>{' '}
                <span style={{ color: 'var(--cm-keyword)' }}>WHERE</span>{' '}
                <span style={{ color: 'var(--app-ink)' }}>city = </span>
                <span style={{ color: 'var(--cm-string)' }}>&apos;上海&apos;</span>{' '}
                <span style={{ color: 'var(--cm-keyword)' }}>LIMIT</span>{' '}
                <span style={{ color: 'var(--cm-number)' }}>20</span>;
              </div>
            </div>
          </div>
        </Section>

        <Section
          icon={<Sparkles size={15} />}
          title="AI 助手"
          description="本地引擎连接 DeepSeek 服务。密钥保存在本机，使用 AI 时会发送问题与必要上下文。"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`chip ${
                aiStatus?.state === 'ready'
                  ? 'chip-success'
                  : aiStatus?.state === 'error'
                    ? 'chip-danger'
                    : ''
              }`}
            >
              {AI_STATE_LABEL[aiStatus?.state ?? ''] ?? '未启动'}
            </span>
            <span className="chip">模型 {aiStatus?.model ?? 'deepseek'}</span>
            <span className="chip">{aiStatus?.configured ? '已配置 Key' : '未配置 Key'}</span>
            <button
              type="button"
              onClick={() => void refreshAi()}
              className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
            >
              刷新状态
            </button>
          </div>

          <div className="mt-3">
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] text-muted">
                API Key
                <span className="ml-1 text-[12px] text-muted">（保存后会重启引擎并清空本地对话历史）</span>
              </span>
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <KeyRound
                    size={12}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
                  />
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(event) => setApiKeyInput(event.target.value)}
                    placeholder={aiStatus?.configured ? '已配置，输入新 Key 可替换' : 'sk-...'}
                    className="field pl-7 font-mono"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handleSaveKey()}
                  disabled={!apiKey.trim() || aiStarting}
                  className="btn btn-primary shrink-0"
                >
                  {aiStarting ? '启动中…' : aiStatus?.configured ? '更新密钥并重启' : '保存密钥并启动'}
                </button>
              </div>
            </label>
            {keyNotice && <p className="mt-1.5 text-[12px] text-success">{keyNotice}</p>}
            {aiError && <p className="mt-1.5 text-[12px] text-danger">{aiError}</p>}
          </div>

          <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-line bg-panel-soft/50 px-3 py-2">
            <div className="min-w-0">
              <p className="text-[12px] text-ink">AI 审计日志</p>
              <p className="mt-0.5 text-[12px] text-muted">导出工具调用与审批记录，便于留档。</p>
            </div>
            <button type="button" onClick={() => void handleExportAudit()} className="btn btn-secondary h-7 shrink-0 text-[12px]">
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
          <div className="grid gap-2">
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
                className="flex items-start gap-2.5 rounded-lg border border-line bg-panel-soft/40 px-3 py-2"
              >
                <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md bg-panel text-muted">
                  {item.icon}
                </span>
                <div className="min-w-0">
                  <p className="text-[12px] font-medium text-ink">{item.title}</p>
                  <p className="mt-0.5 text-[12px] leading-4 text-muted">{item.body}</p>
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
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand text-brand-ink shadow-sm">
              <Terminal size={20} />
            </span>
            <div className="min-w-0">
              <p className="text-[12px] font-semibold text-ink">OpsWharf</p>
              <p className="mt-0.5 font-mono text-[12px] text-muted">
                {info ? `v${info.version} · ${info.platform}` : '—'}
              </p>
            </div>
            <span className="chip ml-auto">
              <Laptop size={10} />
              本地运行
            </span>
          </div>

          <div className="mt-4 rounded-lg border border-line bg-panel-soft/40 px-3 py-2">
            <p className="mb-1.5 text-[12px] font-medium text-muted">快捷键</p>
            <div className="space-y-1.5">
              {[
                { keys: 'Ctrl K', label: '打开命令面板' },
                { keys: 'Ctrl ↵', label: '执行编辑器全部 SQL' },
                { keys: 'Esc', label: '关闭面板或 AI 抽屉' },
                { keys: 'Shift ↵', label: 'AI 输入换行' }
              ].map((item) => (
                <div key={item.keys} className="flex items-center justify-between text-[12px]">
                  <span className="text-muted">{item.label}</span>
                  <span className="kbd">{item.keys}</span>
                </div>
              ))}
            </div>
          </div>

          <p className="mt-3 text-[12px] text-muted">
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
