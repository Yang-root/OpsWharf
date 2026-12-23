import { createPortal } from 'react-dom'
import {
  Boxes,
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  HardDrive,
  Layers,
  Server,
  ShieldCheck,
  X,
  XCircle,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  ConnectionInput,
  ConnectionSummary,
  Environment,
  TestConnectionResult,
  TlsMode
} from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import { confirmAction } from '../../lib/feedback'
import { ErrorNotice } from '../layout/ErrorNotice'

const EMPTY: ConnectionInput = {
  name: '',
  type: 'mysql',
  host: '127.0.0.1',
  port: 3306,
  username: '',
  password: '',
  privateKey: '',
  passphrase: '',
  database: '',
  filePath: '',
  mongoUri: '',
  env: 'test',
  group: '',
  readonly: true,
  tlsMode: 'disable',
  tlsCa: '',
  hostKeyFingerprint: ''
}

const ENV_OPTIONS: { value: Environment; label: string }[] = [
  { value: 'prod', label: '生产' },
  { value: 'test', label: '测试' },
  { value: 'local', label: '本地' }
]

const TYPE_OPTIONS: {
  value: ConnectionInput['type']
  label: string
  port: number
  icon: LucideIcon
}[] = [
  { value: 'mysql', label: 'MySQL', port: 3306, icon: Database },
  { value: 'postgres', label: 'PostgreSQL', port: 5432, icon: Database },
  { value: 'redis', label: 'Redis', port: 6379, icon: Layers },
  { value: 'ssh', label: 'SSH', port: 22, icon: Server },
  { value: 'sqlite', label: 'SQLite', port: 0, icon: HardDrive },
  { value: 'mongodb', label: 'MongoDB', port: 0, icon: Boxes }
]

interface ConnectionDialogProps {
  open: boolean
  editing: ConnectionSummary | null
  onClose: () => void
}

function Field({ label, children, error }: { label: string; children: ReactNode; error?: string }) {
  return (
    <label className="flex flex-col gap-1.5" data-field-error={error ? 'true' : undefined}>
      <span className="text-[12px] font-medium text-muted">{label}</span>
      {children}
      {error && <span role="alert" className="text-[12px] leading-5 text-danger">{error}</span>}
    </label>
  )
}

export function ConnectionDialog({ open, editing, onClose }: ConnectionDialogProps) {
  const save = useConnectionStore((s) => s.save)
  const [form, setForm] = useState<ConnectionInput>(EMPTY)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [showPassword, setShowPassword] = useState(false)
  const [testChanged, setTestChanged] = useState(false)
  const [probing, setProbing] = useState(false)
  const [probeMessage, setProbeMessage] = useState<string | null>(null)
  const baseline = useRef('')
  const requestSequence = useRef(0)
  const formRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    requestSequence.current += 1
    setTesting(false)
    if (!open) return
    setTestResult(null)
    setError(null)
    setFieldErrors({})
    setTestChanged(false)
    setShowPassword(false)

    if (editing) {
      const initial: ConnectionInput = {
        id: editing.id,
        expectedUpdatedAt: editing.updatedAt,
        name: editing.name,
        type: editing.type,
        host: editing.host,
        port: editing.port,
        username: editing.username,
        password: '',
        privateKey: '',
        passphrase: '',
        database: editing.database,
        filePath: editing.filePath,
        mongoUri: editing.mongoUri,
        env: editing.env,
        group: editing.group,
        readonly: editing.readonly,
        tlsMode: editing.tlsMode,
        tlsCa: editing.tlsCa,
        hostKeyFingerprint: editing.hostKeyFingerprint
      }
      setForm(initial)
      baseline.current = JSON.stringify(initial)
    } else {
      setForm({ ...EMPTY })
      baseline.current = JSON.stringify(EMPTY)
    }
    return () => { requestSequence.current += 1 }
  }, [open, editing])

  useEffect(() => {
    formRef.current?.querySelector<HTMLInputElement>('[data-field-error="true"] input')?.focus()
  }, [fieldErrors])

  if (!open) return null

  function patch(part: Partial<ConnectionInput>): void {
    requestSequence.current += 1
    if (testResult || testing) setTestChanged(true)
    setTestResult(null)
    setTesting(false)
    setError(null)
    setFieldErrors({})
    setForm((prev) => ({ ...prev, ...part }))
  }

  async function requestClose(): Promise<void> {
    if (busy) return
    if (JSON.stringify(form) !== baseline.current && !await confirmAction({ title: '放弃连接修改？', message: '当前配置尚未保存。放弃后需要重新填写。', confirmLabel: '放弃修改', cancelLabel: '继续编辑', danger: true })) return
    requestSequence.current += 1
    onClose()
  }

  function validate(forSave: boolean): boolean {
    const errors: Record<string, string> = {}
    if (forSave && !form.name.trim()) errors.name = '请填写连接名称'
    if (form.type === 'sqlite') {
      if (!form.filePath?.trim()) errors.filePath = '请选择数据库文件'
    } else if (form.type === 'mongodb') {
      if (!/^mongodb(?:\+srv)?:\/\//.test(form.mongoUri?.trim() ?? '')) errors.mongoUri = '请填写 mongodb:// 或 mongodb+srv:// 连接串'
    } else {
      if (!form.host.trim()) errors.host = '请填写主机地址'
      if (!Number.isInteger(form.port) || form.port < 1 || form.port > 65535) errors.port = '端口必须是 1–65535 的整数'
      if (form.type !== 'redis' && !form.username.trim()) errors.username = '请填写用户名'
    }

    // TLS：校验证书的模式必须提供可识别的 PEM
    if (form.type === 'mysql' || form.type === 'postgres') {
      const verify = form.tlsMode === 'verify-ca' || form.tlsMode === 'verify-full'
      const ca = (form.tlsCa ?? '').trim()
      if (verify && !ca) errors.tlsCa = '校验证书需要提供 CA 证书'
      else if (ca && !ca.includes('-----BEGIN CERTIFICATE-----')) {
        errors.tlsCa = '请粘贴 PEM 格式的证书（含 BEGIN CERTIFICATE 行）'
      }
    }

    // SSH：已填指纹必须是 SHA256 格式
    const fingerprint = (form.hostKeyFingerprint ?? '').trim()
    if (form.type === 'ssh' && fingerprint && !/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(fingerprint)) {
      errors.hostKeyFingerprint = '指纹格式不正确，应为 SHA256: 开头'
    }
    setFieldErrors(errors)
    return Object.keys(errors).length === 0
  }

  async function handleTest(): Promise<void> {
    if (testing || busy || !validate(false)) return
    const sequence = ++requestSequence.current
    setTesting(true)
    setTestChanged(false)
    setTestResult(null)
    setError(null)
    try {
      const result = await window.api.connections.test({ ...form })
      if (sequence === requestSequence.current) setTestResult(result)
    } catch (err) {
      if (sequence === requestSequence.current) setError(err instanceof Error ? err.message : '测试失败')
    } finally {
      if (sequence === requestSequence.current) setTesting(false)
    }
  }

  async function handleProbeHostKey(): Promise<void> {
    if (probing) return
    const host = form.host.trim()
    if (!host) {
      setFieldErrors({ host: '请先填写主机地址' })
      return
    }
    setProbing(true)
    setProbeMessage(null)
    try {
      const result = await window.api.ssh.probeHostKey({ host, port: form.port })
      if (result.ok && result.fingerprint) {
        patch({ hostKeyFingerprint: result.fingerprint })
        setProbeMessage(`${result.message}（${result.algorithm ?? '未知算法'}）`)
      } else {
        setProbeMessage(result.message)
      }
    } catch (err) {
      setProbeMessage(err instanceof Error ? err.message : '读取主机指纹失败')
    } finally {
      setProbing(false)
    }
  }

  async function handlePickFile(): Promise<void> {
    setError(null)
    try {
      const picked = await window.api.connections.pickSqliteFile()
      if (picked) patch({ filePath: picked })
    } catch (err) {
      setError(err instanceof Error ? err.message : '选择文件失败')
    }
  }

  async function handleSave(): Promise<void> {
    if (busy || testing || !validate(true)) return
    setBusy(true)
    setError(null)
    try {
      await save(form)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={() => void requestClose()}>
      <div
        ref={formRef}
        className="dialog-panel w-[620px] max-w-full"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-6 py-4">
          <div>
            <h2 className="text-[14px] font-semibold tracking-tight text-ink">
              {editing ? '编辑连接' : '新建连接'}
            </h2>
            <p className="mt-0.5 text-[12px] text-muted">
              连接配置保存在本机，密码与私钥经系统加密后存储。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void requestClose()}
            disabled={busy}
            aria-label="关闭"
            className="icon-btn -mr-1 -mt-1"
          >
            <X size={15} />
          </button>
        </div>

        <div className="max-h-[calc(100vh-220px)] overflow-y-auto px-6 py-4">
          <fieldset disabled={busy} className="min-w-0 border-0 p-0">
          <p className="mb-2 text-[12px] font-medium text-muted">连接类型</p>
          <div className="grid grid-cols-3 gap-2">
            {TYPE_OPTIONS.map((option) => {
              const Icon = option.icon
              const active = form.type === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() =>
                    patch({
                      type: option.value,
                      port: option.port,
                      readonly: option.value === 'mysql' || option.value === 'postgres' ? form.readonly : true,
                      database:
                        option.value === 'redis'
                          ? '0'
                          : option.value === 'postgres'
                            ? 'postgres'
                            : ''
                    })
                  }
                  className={`type-tile ${active ? 'is-active' : ''}`}
                >
                  <span className={`conn-icon conn-icon-${option.value} h-9 w-9`}>
                    <Icon size={18} />
                  </span>
                  <span className={`text-[12px] font-medium ${active ? 'text-brand' : 'text-ink'}`}>
                    {option.label}
                  </span>
                  <span className="font-mono text-[12px] text-muted">
                    {option.port > 0
                      ? `:${option.port}`
                      : option.value === 'mongodb'
                        ? '连接串'
                        : '文件'}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-3">
            <Field label="连接名称" error={fieldErrors.name}>
              <input
                data-autofocus
                className="field"
                value={form.name}
                placeholder="如 mysql-prod"
                onChange={(e) => patch({ name: e.target.value })}
              />
            </Field>

            <Field label="环境">
              <select
                className="field"
                value={form.env}
                onChange={(e) => patch({ env: e.target.value as Environment })}
              >
                {ENV_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>

            {form.type === 'sqlite' && (
              <div className="col-span-2">
                <Field label="数据库文件" error={fieldErrors.filePath}>
                  <div className="flex gap-2">
                    <input
                      className="field min-w-0 flex-1 font-mono"
                      value={form.filePath ?? ''}
                      placeholder="选择 .db / .sqlite / .sqlite3 文件"
                      readOnly
                    />
                    <button
                      type="button"
                      onClick={() => void handlePickFile()}
                      className="btn btn-secondary shrink-0"
                    >
                      选择文件
                    </button>
                  </div>
                </Field>
              </div>
            )}

            {form.type === 'mongodb' && (
              <>
                <div className="col-span-2">
                  <Field label="连接串（不含密码）" error={fieldErrors.mongoUri}>
                    <input
                      className="field font-mono"
                      value={form.mongoUri ?? ''}
                      placeholder="mongodb://user@host:27017/shop?authSource=admin"
                      onChange={(e) => patch({ mongoUri: e.target.value })}
                    />
                  </Field>
                  <p className="mt-1 text-[12px] text-muted">
                    支持 mongodb:// 与 mongodb+srv://；连接串中不要包含密码。
                  </p>
                </div>

                <div className="col-span-2">
                  <Field label={form.rotateCredentials ? '新密码' : editing ? '密码（留空保持不变）' : '密码（可选）'}>
                    <input
                      className="field"
                      type={showPassword ? "text" : "password"}
                      value={form.password ?? ''}
                      placeholder={editing ? '••••••••' : ''}
                      onChange={(e) => patch({ password: e.target.value })}
                    />
                  </Field>
                </div>
              </>
            )}

            {form.type !== 'sqlite' && form.type !== 'mongodb' && (
              <>
                <Field label="主机" error={fieldErrors.host}>
                  <input
                    className="field font-mono"
                    value={form.host}
                    placeholder="127.0.0.1"
                    onChange={(e) => patch({ host: e.target.value })}
                  />
                </Field>

                <Field label="端口" error={fieldErrors.port}>
                  <input
                    className="field font-mono"
                    type="number"
                    value={form.port}
                    onChange={(e) => patch({ port: Number(e.target.value) })}
                  />
                </Field>

                <Field label={form.type === 'redis' ? '用户名（可选）' : '用户名'} error={fieldErrors.username}>
                  <input
                    className="field"
                    value={form.username}
                    placeholder={form.type === 'redis' ? 'default' : 'readonly'}
                    onChange={(e) => patch({ username: e.target.value })}
                  />
                </Field>

                <Field
                  label={
                    form.rotateCredentials ? '新密码' : form.type === 'redis'
                      ? '密码（可选）'
                      : editing
                        ? '密码（留空保持不变）'
                        : '密码'
                  }
                >
                  <input
                    className="field"
                    type={showPassword ? "text" : "password"}
                    value={form.password ?? ''}
                    placeholder={editing ? '••••••••' : ''}
                    onChange={(e) => patch({ password: e.target.value })}
                  />
                </Field>

                <Field
                  label={
                    form.type === 'redis'
                      ? '默认库（0）'
                      : form.type === 'ssh'
                        ? '默认目录（可选）'
                        : '数据库（可选）'
                  }
                >
                  <input
                    className="field font-mono"
                    value={form.database}
                    placeholder={
                      form.type === 'redis'
                        ? '0'
                        : form.type === 'ssh'
                          ? '/home/user'
                          : form.type === 'postgres'
                            ? 'postgres'
                            : 'shop'
                    }
                    onChange={(e) => patch({ database: e.target.value })}
                  />
                </Field>
              </>
            )}

            {(form.type === 'mysql' || form.type === 'postgres') && (
              <>
                <Field label="TLS 模式">
                  <select
                    className="field"
                    value={form.tlsMode ?? 'disable'}
                    onChange={(e) => patch({ tlsMode: e.target.value as TlsMode })}
                  >
                    <option value="disable">关闭（不加密）</option>
                    <option value="require">仅加密（不校验证书，无法防中间人）</option>
                    <option value="verify-ca">校验 CA 证书</option>
                    <option value="verify-full">校验 CA 证书与主机名</option>
                  </select>
                </Field>

                {(form.tlsMode === 'verify-ca' || form.tlsMode === 'verify-full') && (
                  <div className="col-span-2">
                    <Field label="CA 证书（PEM）" error={fieldErrors.tlsCa}>
                      <textarea
                        rows={4}
                        spellCheck={false}
                        className="field h-auto resize-none py-2 font-mono text-[12px] leading-5"
                        value={form.tlsCa ?? ''}
                        placeholder="-----BEGIN CERTIFICATE-----"
                        onChange={(e) => patch({ tlsCa: e.target.value })}
                      />
                    </Field>
                  </div>
                )}
              </>
            )}

            <Field label="分组（可选）">
              <input
                className="field"
                value={form.group ?? ''}
                placeholder="如 订单系统；留空按环境分组"
                onChange={(e) => patch({ group: e.target.value })}
              />
            </Field>

            {form.type === 'ssh' && (
              <>
                <div className="col-span-2">
                  <Field
                    label={
                      form.rotateCredentials ? '新私钥（留空清除旧私钥）' : editing?.hasPrivateKey
                        ? '私钥（已保存，留空保持不变）'
                        : '私钥（PEM，可选；不填则用密码登录）'
                    }
                  >
                    <textarea
                      rows={3}
                      spellCheck={false}
                      className="field h-auto resize-none py-2 font-mono text-[12px] leading-5"
                      value={form.privateKey ?? ''}
                      placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                      onChange={(e) => patch({ privateKey: e.target.value })}
                    />
                  </Field>
                </div>

                <Field label="私钥口令（可选）">
                  <input
                    className="field"
                    type={showPassword ? "text" : "password"}
                    value={form.passphrase ?? ''}
                    placeholder="加密私钥的口令"
                    onChange={(e) => patch({ passphrase: e.target.value })}
                  />
                </Field>

                <div
                  className="col-span-2 flex flex-col gap-1.5"
                  data-field-error={fieldErrors.hostKeyFingerprint ? 'true' : undefined}
                >
                  <span className="text-[12px] font-medium text-muted">
                    主机指纹（首次连接自动固定，指纹变化会拒绝连接）
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      className="field min-w-0 flex-1 font-mono text-[12px]"
                      value={form.hostKeyFingerprint ?? ''}
                      placeholder="SHA256:… 可留空，首次连接后自动记录"
                      onChange={(e) => patch({ hostKeyFingerprint: e.target.value })}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary shrink-0"
                      disabled={probing}
                      onClick={() => void handleProbeHostKey()}
                    >
                      {probing ? '读取中…' : '读取指纹'}
                    </button>
                  </div>
                  {fieldErrors.hostKeyFingerprint && (
                    <span role="alert" className="text-[12px] leading-5 text-danger">
                      {fieldErrors.hostKeyFingerprint}
                    </span>
                  )}
                  {probeMessage && (
                    <span role="status" className="text-[12px] leading-5 text-muted">
                      {probeMessage}
                    </span>
                  )}
                </div>
              </>
            )}
          </div>

          {editing && form.type!=='sqlite' && (
            <label className="mt-3 flex items-start gap-2.5 rounded-xl border border-line bg-panel-soft px-3 py-2.5 text-[12px]">
              <input type="checkbox" className="mt-0.5" checked={!!form.rotateCredentials}
                disabled={busy || testing} onChange={event=>patch({rotateCredentials:event.target.checked})} />
              <span>
                <span className="block font-medium text-ink">轮换本机凭据</span>
                <span className="text-muted">上次整组保存 {editing.credentialRotatedAt?new Date(editing.credentialRotatedAt).toLocaleDateString():'时间未知'}。勾选后测试仅使用新凭据，保存时清除未填写的旧密码、私钥和口令。远端账号保持原样。</span>
              </span>
            </label>
          )}
          <label className="mt-4 flex items-start gap-2.5 rounded-xl border border-line bg-panel-soft px-3 py-2.5">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={
                form.readonly ||
                form.type === 'ssh' ||
                form.type === 'sqlite' ||
                form.type === 'mongodb'
              }
              disabled={
                form.type === 'ssh' ||
                form.type === 'sqlite' ||
                form.type === 'mongodb'
              }
              onChange={(e) => patch({ readonly: e.target.checked })}
            />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-[12px] text-ink">
                <ShieldCheck size={12} className="text-brand" />
                {form.type === 'ssh' ? '终端与 AI 权限说明' : '只读模式'}
              </span>
              <span className="mt-0.5 block text-[12px] leading-4 text-muted">
                {form.type === 'mysql' || form.type === 'postgres'
                  ? '开启后仅允许受支持的只读查询；写操作需关闭只读并输入连接名确认。'
                  : form.type === 'sqlite'
                    ? 'SQLite 连接强制只读，仅允许 SELECT / EXPLAIN。'
                    : form.type === 'mongodb'
                      ? 'MongoDB 连接强制只读，仅允许 find / aggregate / count / distinct。'
                      : form.type === 'ssh' ? 'SSH 终端按远端账号权限执行；AI 文件写入受独立限制。' : 'Redis 命令受只读策略限制，写操作会单独校验与确认。'}
              </span>
            </span>
          </label>

          <label className="mt-3 flex items-center gap-2 text-[12px] text-muted">
            <input type="checkbox" checked={showPassword} onChange={(event) => setShowPassword(event.target.checked)} />
            {showPassword ? <EyeOff size={13} /> : <Eye size={13} />}临时显示密码
          </label>
          {testChanged && <p role="status" className="mt-3 text-[12px] text-muted">配置已修改，请重新测试连接。</p>}
          {testResult && (
            <div
              className={`mt-3 flex items-start gap-1.5 rounded-lg border px-2.5 py-2 text-[12px] ${
                testResult.ok
                  ? 'border-success/25 bg-success/10 text-success'
                  : 'border-danger/25 bg-danger/10 text-danger'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 size={13} className="mt-px shrink-0" />
              ) : (
                <XCircle size={13} className="mt-px shrink-0" />
              )}
              <span className="min-w-0">
                {testResult.message}
                {typeof testResult.latencyMs === 'number' ? ` · ${testResult.latencyMs}ms` : ''}
              </span>
            </div>
          )}
          {error && (
            <div className="mt-3 rounded-lg border border-danger/25 bg-danger/10 px-2.5 py-2 text-[12px] text-danger"><ErrorNotice message={error} /></div>
          )}
          </fieldset>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-line px-6 py-3.5">
          <button
            type="button"
            onClick={() => void handleTest()}
            disabled={testing || busy}
            className="btn btn-secondary"
          >
            {testing ? '测试中…' : '测试连接'}
          </button>

          <div className="flex items-center gap-2">
            <button type="button" data-dialog-close disabled={busy} onClick={() => void requestClose()} className="btn btn-ghost">
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={busy || testing}
              className="btn btn-primary"
            >
              {busy ? '保存中…' : editing ? '保存修改' : '创建连接'}
            </button>
          </div>
        </div>
      </div>
    </div>
  , document.body)
}
