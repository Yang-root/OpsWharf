import { useLayoutEffect, useState, type DependencyList } from 'react'
import { PreviewGate, expiresAt, type ChangePreview } from '../../lib/preview-gate'

export function useChangePreview<T extends ChangePreview>(
  dependencies: DependencyList, clearName: (text: string) => void, report: (text: string) => void
) {
  const [gate] = useState(() => new PreviewGate())
  const [value, setValue] = useState<T | null>(null)
  function clear() {
    clearName('')
    setValue(null)
    return gate.reset()
  }
  useLayoutEffect(() => {
    clear()
    return () => { gate.reset() }
  }, dependencies)
  useLayoutEffect(() => {
    if (!value) return
    const timer = window.setTimeout(() => {
      clear()
      report('预览已过期，请重新预览。')
    }, Math.max(0, expiresAt(value) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [value])

  async function prepare<R extends T>(request: () => Promise<R>): Promise<R | null> {
    const token = clear()
    try {
      const result = await request()
      if (!gate.current(token)) return null
      if (!gate.accept(token, result)) {
        report('预览已过期或部署目标不一致，请重新预览。')
        return null
      }
      setValue(result)
      return result
    } catch (error) {
      if (gate.current(token)) throw error
      return null
    }
  }
  function consume() {
    if (!value) return false
    if (!gate.consume(value)) {
      report('预览已失效或已提交，请核对任务记录。')
      return false
    }
    clearName('')
    setValue(null)
    return true
  }
  return { value, prepare, consume, clear }
}

const environments = { test: '测试', prod: '生产', local: '本地' }
export function ChangePreviewFields({ value }: { value: ChangePreview }) {
  const d = 'deployPreview' in value ? value.deployPreview : value
  const h = d.health
  const warnings = [...new Set([...d.warnings, ...value.warnings])]
  const fields = [
    ['目标连接', d.connectionName + ' · ' + environments[d.env]],
    ['项目与版本', d.project + ' · v' + d.version],
    ['内容摘要', d.contentHash],
    ['镜像', d.images.join('、') || '未声明'],
    ['端口', d.ports.join('、') || '未声明'],
    ['变量键', d.envKeys.join('、') || '无'],
    ['健康检查', (h.type === 'http' ? 'HTTP ' + (h.url ?? '') : 'Compose') +
      ' · ' + h.windowMs / 1000 + ' 秒内每 ' + h.intervalMs / 1000 + ' 秒检查'],
    ['部署超时', d.timeoutMs / 1000 + ' 秒'],
    ['确认截止', new Date(expiresAt(value)).toLocaleString()],
    ['确认要求', d.env === 'prod' ? '输入生产连接名并确认' : '人工确认']
  ]
  return <div data-change-preview={d.previewId} className="mt-2 space-y-2 text-[12px]">
    <dl className="grid grid-cols-[84px_minmax(0,1fr)] gap-x-2 gap-y-1">
      {fields.map(([name, text]) => <div key={name} className="contents">
        <dt className="text-muted">{name}</dt>
        <dd className="select-text break-all text-ink">{text}</dd>
      </div>)}
    </dl>
    {warnings.length > 0 && <div className="rounded-lg bg-warn/10 p-2 text-warn">
      <strong>风险提示</strong>
      <ul>{warnings.map(w => <li key={w} className="break-words">{w}</li>)}</ul>
    </div>}
  </div>
}
