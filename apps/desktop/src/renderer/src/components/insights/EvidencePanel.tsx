import type { InsightContext } from '@shared/insights'
import { card } from './presentation'

export function EvidencePanel({ context }: { context: InsightContext }) {
  return (
    <section className={card + ' space-y-2 break-words'}>
      <h3 className="font-semibold">初步分析</h3>
      {context.facts.length > 0 && (
        <details>
          <summary className="cursor-pointer text-brand">实测与样本 · {context.facts.length} 条</summary>
          {context.facts.map((fact, i) => <p className="mt-1 break-all" key={i}>{fact}</p>)}
        </details>
      )}
      {!context.candidates.length && <p>暂不能确定根因，当前证据不足以提出具体候选原因。</p>}
      {context.candidates.map((item, i) => (
        <div key={i} className="rounded-md bg-panel-soft p-2">
          <strong className="font-medium text-warn">候选 {i + 1} · {item.cause}</strong>
          <p>依据 · {item.support}</p>
          <p className="text-muted">待核对 · {item.counter}</p>
          <p>下一步 · {item.next}</p>
        </div>
      ))}
      {context.references.map((value, i) => <p key={i}>参考 · {value}</p>)}
      <ul className="list-inside list-disc text-muted">
        {[...new Set(context.gaps)].map((value, i) => <li key={i}>{value}</li>)}
      </ul>
    </section>
  )
}
