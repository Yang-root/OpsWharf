import type { Environment } from '@shared/api'
import { METRICS, type InsightRule, type Metric } from '@shared/insights'
import { connectionLabel, grid, type InsightProps } from './presentation'

export function defaultRule(metric: Metric): InsightRule {
  return { metric, operator: metric === 'replicas' ? 'lt' : 'gte', threshold: METRICS[metric].threshold,
    exceptions: [], basis: '' }
}
export const metrics = Object.keys(METRICS) as Metric[]

export function RuleEditor({ value, onChange, remove, env, connections }: {
  value: InsightRule
  onChange: (value: InsightRule) => void
  remove?: () => void
  env: Environment
  connections: InsightProps['connections']
}) {
  const eligible = connections.filter((row) => row.env === env && row.type === METRICS[value.metric].type)
  return (
    <div className="space-y-2 rounded-lg bg-panel-soft p-2">
      <div className={grid}>
        <label>指标
          <select className="field" value={value.metric} onChange={(e) => onChange(defaultRule(e.target.value as Metric))}>
            {metrics.map((key) => <option key={key} value={key}>{METRICS[key].label}</option>)}
          </select>
        </label>
        <label>触发异常
          <select className="field" value={value.operator}
            onChange={(e) => onChange({ ...value, operator: e.target.value as InsightRule['operator'] })}>
            <option value="gte">大于或等于</option><option value="lt">小于</option>
          </select>
        </label>
        <label>阈值
          <input className="field" required type="number" min="0" step="any" max="1000000000000"
            value={Number.isNaN(value.threshold) ? '' : value.threshold}
            onChange={(e) => onChange({ ...value, threshold: e.target.valueAsNumber })} />
        </label>
        <label>检查依据
          <input className="field" required maxLength={180} value={value.basis} placeholder="例如容量基线"
            onChange={(e) => onChange({ ...value, basis: e.target.value })} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <code className="text-muted">{METRICS[value.metric].template}</code>
        {!!eligible.length && <details>
          <summary className="cursor-pointer text-brand">例外连接 · {value.exceptions.length}</summary>
          {eligible.map((row) => (
            <label key={row.id} className="mt-1 flex items-center gap-1">
              <input type="checkbox" checked={value.exceptions.includes(row.id)}
                onChange={(e) => onChange({ ...value, exceptions: e.target.checked
                  ? [...value.exceptions, row.id] : value.exceptions.filter((id) => id !== row.id) })} />
              {connectionLabel(row)}
            </label>
          ))}
        </details>}
        {remove && <button type="button" className="btn btn-danger ml-auto" onClick={remove}>移除</button>}
      </div>
    </div>
  )
}
