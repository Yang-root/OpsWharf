import { useState } from 'react'
import type { RunbookDefinition, RunbookInput } from '@shared/api'

interface Props {
  source: RunbookDefinition | null
  onClose: () => void
  onSaved: (book: RunbookDefinition) => void
}

export function RunbookEditor({ source, onClose, onSaved }: Props) {
  const [name, setName] = useState((source?.name ?? '') + (source?.builtin ? ' 副本' : ''))
  const [description, setDescription] = useState(source?.description ?? '')
  const [body, setBody] = useState(() => JSON.stringify({
    parameters: source?.parameters ?? [],
    steps: source?.steps ?? [{ id: 'metrics', title: '读取主机指标', tool: 'ssh.metrics', params: {} }],
    verification: source?.verification ?? [],
    recovery: source?.recovery ?? []
  }, null, 2))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    setBusy(true)
    setError('')
    try {
      const { parameters, steps, verification, recovery } = JSON.parse(body) as RunbookInput
      const book = await window.api.runbooks.save({
        id: source && !source.builtin ? source.id : undefined, name, description,
        parameters, steps, verification, recovery
      })
      onSaved(book)
    } catch (e) {
      setError(e instanceof SyntaxError ? '步骤 JSON 语法有误，请检查括号、引号和逗号' : e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }
  return <section className="space-y-3 rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4 text-[12px]">
    <h2 className="font-semibold">{source && !source.builtin ? '修订手册 · v' + source.version : '创建自定义手册'}</h2>
    <input autoFocus className="field w-full" aria-label="手册名称" placeholder="手册名称" maxLength={80} value={name} onChange={e => setName(e.target.value)} />
    <input className="field w-full" aria-label="适用条件" placeholder="适用条件与预期结果" maxLength={500} value={description} onChange={e => setDescription(e.target.value)} />
    <p className="leading-5 text-muted">可用工具为 ssh.metrics、docker.ps、service.status、service.logs 和 service.action。使用 {'{{unit}}'} 引用参数。恢复步骤仅作人工参考，不自动执行。请勿填写凭据。</p>
    <textarea className="h-[38vh] w-full rounded border border-line bg-canvas p-3 font-mono leading-5" aria-label="参数与步骤 JSON" value={body} maxLength={50000} spellCheck={false} onChange={e => setBody(e.target.value)} />
    {error && <p role="alert" className="text-danger">{error}</p>}
    <div className="flex gap-2">
      <button className="btn btn-primary" disabled={busy || !name.trim()} onClick={() => void save()}>校验并保存</button>
      <button className="btn" disabled={busy} onClick={onClose}>取消</button>
    </div>
  </section>
}
