import { useEffect, useState, type ReactNode } from 'react'
import type { ConnectionInput, ConnectionSummary, Environment, TestConnectionResult } from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'

const INPUT_CLASS =
  'w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-[12px] text-ink placeholder:text-muted/50 focus:border-brand/50 focus:outline-none'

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
  env: 'test',
  group: '',
  readonly: true
}

const ENV_OPTIONS: { value: Environment; label: string }[] = [
  { value: 'prod', label: '生产' },
  { value: 'test', label: '测试' },
  { value: 'local', label: '本地' }
]

const TYPE_OPTIONS: { value: ConnectionInput['type']; label: string; port: number }[] = [
  { value: 'mysql', label: 'MySQL', port: 3306 },
  { value: 'redis', label: 'Redis', port: 6379 },
  { value: 'ssh', label: 'SSH', port: 22 }
]

interface ConnectionDialogProps {
  open: boolean
  editing: ConnectionSummary | null
  onClose: () => void
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-muted">{label}</span>
      {children}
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

  useEffect(() => {
    if (!open) return
    setTestResult(null)
    setError(null)

    if (editing) {
      setForm({
        id: editing.id,
        name: editing.name,
        type: editing.type,
        host: editing.host,
        port: editing.port,
        username: editing.username,
        password: '',
        privateKey: '',
        passphrase: '',
        database: editing.database,
        env: editing.env,
        group: editing.group,
        readonly: editing.readonly
      })
    } else {
      setForm({ ...EMPTY })
    }
  }, [open, editing])

  if (!open) return null

  function patch(part: Partial<ConnectionInput>): void {
    setForm((prev) => ({ ...prev, ...part }))
  }

  async function handleTest(): Promise<void> {
    setTesting(true)
    setTestResult(null)
    setError(null)
    try {
      setTestResult(await window.api.connections.test(form))
    } catch (err) {
      setError(err instanceof Error ? err.message : '测试失败')
    } finally {
      setTesting(false)
    }
  }

  async function handleSave(): Promise<void> {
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

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-6">
      <div className="w-[560px] max-w-full rounded-xl border border-line bg-panel p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[14px] font-medium">{editing ? '编辑连接' : '新建连接'}</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-1 text-[12px] text-muted transition-colors hover:text-ink"
          >
            关闭
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="连接名称">
            <input
              className={INPUT_CLASS}
              value={form.name}
              placeholder="如 mysql-prod"
              onChange={(e) => patch({ name: e.target.value })}
            />
          </Field>

          <Field label="环境">
            <select
              className={INPUT_CLASS}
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

          <Field label="分组（可选）">
            <input
              className={INPUT_CLASS}
              value={form.group ?? ''}
              placeholder="如 订单系统；留空按环境分组"
              onChange={(e) => patch({ group: e.target.value })}
            />
          </Field>

          <Field label="类型">
            <select
              className={INPUT_CLASS}
              value={form.type}
              onChange={(e) => {
                const option = TYPE_OPTIONS.find((item) => item.value === e.target.value)
                if (!option) return
                patch({
                  type: option.value,
                  port: option.port,
                  database: option.value === 'redis' ? '0' : ''
                })
              }}
            >
              {TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>

          <Field
            label={
              form.type === 'redis' ? '默认库（0）' : form.type === 'ssh' ? '默认目录（可选）' : '数据库（可选）'
            }
          >
            <input
              className={INPUT_CLASS}
              value={form.database}
              placeholder={form.type === 'redis' ? '0' : form.type === 'ssh' ? '/home/user' : 'shop'}
              onChange={(e) => patch({ database: e.target.value })}
            />
          </Field>

          <Field label="主机">
            <input
              className={INPUT_CLASS}
              value={form.host}
              placeholder="127.0.0.1"
              onChange={(e) => patch({ host: e.target.value })}
            />
          </Field>

          <Field label="端口">
            <input
              className={INPUT_CLASS}
              type="number"
              value={form.port}
              onChange={(e) => patch({ port: Number(e.target.value) })}
            />
          </Field>

          <Field label={form.type === 'redis' ? '用户名（可选）' : '用户名'}>
            <input
              className={INPUT_CLASS}
              value={form.username}
              placeholder={form.type === 'redis' ? 'default' : 'readonly'}
              onChange={(e) => patch({ username: e.target.value })}
            />
          </Field>

          <Field
            label={
              form.type === 'redis'
                ? '密码（可选）'
                : editing
                  ? '密码（留空保持不变）'
                  : '密码'
            }
          >
            <input
              className={INPUT_CLASS}
              type="password"
              value={form.password ?? ''}
              placeholder={editing ? '••••••••' : ''}
              onChange={(e) => patch({ password: e.target.value })}
            />
          </Field>

          {form.type === 'ssh' && (
            <>
              <div className="col-span-2">
                <Field
                  label={
                    editing?.hasPrivateKey
                      ? '私钥（已保存，留空保持不变）'
                      : '私钥（PEM，可选；不填则用密码登录）'
                  }
                >
                  <textarea
                    rows={3}
                    spellCheck={false}
                    className={`${INPUT_CLASS} resize-none font-mono`}
                    value={form.privateKey ?? ''}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    onChange={(e) => patch({ privateKey: e.target.value })}
                  />
                </Field>
              </div>

              <Field label="私钥口令（可选）">
                <input
                  className={INPUT_CLASS}
                  type="password"
                  value={form.passphrase ?? ''}
                  placeholder="加密私钥的口令"
                  onChange={(e) => patch({ passphrase: e.target.value })}
                />
              </Field>
            </>
          )}
        </div>

        <label className="mt-3 flex items-center gap-2 text-[11px] text-muted">
          <input
            type="checkbox"
            checked={form.readonly || form.type !== 'mysql'}
            disabled={form.type !== 'mysql'}
            onChange={(e) => patch({ readonly: e.target.checked })}
          />
          只读模式
          {form.type !== 'mysql' && <span className="text-[10px] text-muted/60">（Redis / SSH 强制只读）</span>}
        </label>

        {testResult && (
          <p className={`mt-3 text-[11px] ${testResult.ok ? 'text-brand' : 'text-danger'}`}>
            {testResult.message}
            {typeof testResult.latencyMs === 'number' ? ` · ${testResult.latencyMs}ms` : ''}
          </p>
        )}
        {error && <p className="mt-3 text-[11px] text-danger">{error}</p>}

        <div className="mt-5 flex items-center justify-between">
          <button
            type="button"
            onClick={() => void handleTest()}
            disabled={testing}
            className="rounded-md border border-line px-3 py-1.5 text-[12px] text-muted transition-colors hover:border-brand/40 hover:text-ink disabled:opacity-50"
          >
            {testing ? '测试中…' : '测试连接'}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-[12px] text-muted transition-colors hover:text-ink"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={busy}
              className="rounded-md bg-brand px-3 py-1.5 text-[12px] font-medium text-[#04331c] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {busy ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
