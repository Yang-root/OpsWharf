import type { ChangePreviewSummary } from '@shared/api'

export interface ChangePreviewBlockProps {
  preview: ChangePreviewSummary
  /** 144 对话内权限卡片可传 compact 紧凑展示 */
  compact?: boolean
}

const ENV_LABELS: Record<'local' | 'test' | 'prod', string> = {
  local: '本地',
  test: '测试',
  prod: '生产'
}

const IMPACT_LABELS: Record<string, string> = {
  none: '无中断',
  reload: '平滑重载',
  restart: '重启',
  recreate: '重建',
  stop: '停止',
  scale: '扩缩容',
  config_change: '配置变更'
}

const OP_LABELS: Record<string, string> = {
  create: '新建',
  update: '修改',
  delete: '删除',
  replace: '替换',
  execute: '执行',
  unchanged: '无变化'
}

/**
 * 135 与 144 共享的独立纯预演展示组件（无 Store/IPC 依赖，适配明暗主题与窄屏）。
 */
export function ChangePreviewBlock({ preview, compact = false }: ChangePreviewBlockProps) {
  const envText = preview.target.env ? ENV_LABELS[preview.target.env] : null
  const pad = compact ? 'p-2.5' : 'p-3'

  return (
    <section
      data-change-preview={preview.previewId}
      className={`space-y-2.5 rounded-2xl border border-line bg-panel-soft ${pad} text-xs text-ink`}
    >
      {/* 目标与修订头 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="rounded-md border border-line bg-panel px-2 py-0.5 font-medium">
          {preview.target.connectionName ?? preview.target.connectionId ?? '本机工作台'}
        </span>
        {envText && (
          <span
            className={`rounded-md px-2 py-0.5 font-medium ${
              preview.target.env === 'prod'
                ? 'bg-danger/15 text-danger'
                : preview.target.env === 'test'
                  ? 'bg-warn/15 text-warn'
                  : 'bg-panel text-muted'
            }`}
          >
            {envText}
          </span>
        )}
        {preview.target.resourceId && (
          <span className="min-w-0 break-all rounded-md bg-panel px-2 py-0.5 font-mono text-[11px] text-muted">
            {preview.target.resourceId}
          </span>
        )}
        {preview.target.targetRevision && (
          <span
            title="目标连接修订前 12 位摘要"
            className="rounded-md bg-panel px-2 py-0.5 font-mono text-[11px] text-muted"
          >
            修订 {preview.target.targetRevision}
          </span>
        )}
      </div>

      {/* 意图摘要 */}
      <p className="break-words text-[13px] font-medium leading-snug text-ink">
        {preview.intentSummary}
      </p>

      {/* 变更要点 */}
      {preview.changes.length > 0 && (
        <div className="space-y-1">
          <div className="font-medium text-muted">变更要点</div>
          <ul className="list-disc space-y-0.5 pl-4 text-ink">
            {preview.changes.map((item, idx) => (
              <li key={idx} className="break-words">
                {item}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 受影响服务 */}
      {preview.affectedServices.length > 0 && (
        <div className="space-y-1">
          <div className="font-medium text-muted">受影响服务</div>
          <div className="flex flex-wrap gap-1.5">
            {preview.affectedServices.map((svc, idx) => (
              <span
                key={idx}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 ${
                  svc.mayInterruptTraffic
                    ? 'border-warn/40 bg-warn/10 text-warn'
                    : 'border-line bg-panel text-ink'
                }`}
              >
                <span className="font-mono">{svc.name}</span>
                <span>· {IMPACT_LABELS[svc.expectedImpact] ?? svc.expectedImpact}</span>
                {svc.mayInterruptTraffic && <span className="font-medium">（可能影响流量）</span>}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* 包版本变化 */}
      {preview.packageChanges.length > 0 && (
        <div className="space-y-1">
          <div className="font-medium text-muted">包与镜像变化</div>
          <div className="overflow-x-auto rounded-xl border border-line bg-panel">
            <table className="w-full border-collapse text-left text-[11px]">
              <thead>
                <tr className="border-b border-line text-muted">
                  <th className="px-2 py-1 font-medium">组件</th>
                  <th className="px-2 py-1 font-medium">动作</th>
                  <th className="px-2 py-1 font-medium">当前 → 目标</th>
                </tr>
              </thead>
              <tbody>
                {preview.packageChanges.map((pkg, idx) => (
                  <tr key={idx} className="border-b border-line/60 last:border-b-0">
                    <td className="break-all px-2 py-1 font-mono">{pkg.name}</td>
                    <td className="px-2 py-1">{pkg.action}</td>
                    <td className="break-all px-2 py-1 font-mono text-muted">
                      {pkg.currentVersion ?? '—'} → {pkg.targetVersion ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 差异 / 脚本预览（可折叠，标注不可信远端数据） */}
      {preview.diffs.length > 0 && (
        <div className="space-y-1.5">
          {preview.diffs.map((diff, idx) => {
            const body = diff.unifiedDiff ?? diff.contentPreview
            return (
              <details
                key={idx}
                open={!compact && idx === 0}
                className="rounded-xl border border-line bg-panel"
              >
                <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 font-medium select-none">
                  <span className="min-w-0 break-all font-mono text-[11px]">
                    {OP_LABELS[diff.operation] ?? diff.operation} · {diff.target}
                  </span>
                  <span className="shrink-0 text-[11px] text-muted">
                    远端数据仅作展示{diff.truncated ? ' · 已截断' : ''}
                  </span>
                </summary>
                {body && (
                  <pre className="max-h-48 overflow-auto border-t border-line p-2.5 font-mono text-[11px] whitespace-pre-wrap break-all select-text">
                    {body}
                  </pre>
                )}
              </details>
            )
          })}
        </div>
      )}

      {/* 冲突与风险提示 */}
      {((preview.conflicts && preview.conflicts.length > 0) || preview.warnings.length > 0) && (
        <div className="space-y-1 rounded-xl border border-warn/35 bg-warn/10 p-2 text-warn">
          {preview.conflicts?.map((item, idx) => (
            <div key={`c-${idx}`} className="break-words">
              <span className="font-semibold">
                [{item.severity === 'blocking' ? '阻断' : '提醒'} · {item.code}]
              </span>{' '}
              {item.message}
              {item.suggestion ? `（建议：${item.suggestion}）` : ''}
            </div>
          ))}
          {preview.warnings.map((warn, idx) => (
            <div key={`w-${idx}`} className="break-words">
              · {warn}
            </div>
          ))}
        </div>
      )}

      {/* 验证与回滚方案 */}
      <div className="grid grid-cols-1 gap-2 rounded-xl border border-line bg-panel p-2 sm:grid-cols-2">
        <div className="min-w-0 space-y-0.5">
          <div className="font-medium text-muted">验证方式</div>
          <div className="break-words text-ink">
            {preview.verification.checks.length > 0
              ? preview.verification.checks.join('；')
              : '人工复验'}
          </div>
        </div>
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1 font-medium text-muted">
            <span>回滚方式</span>
            {!preview.rollback.supported && (
              <span className="rounded bg-danger/15 px-1.5 py-0.2 text-[10px] text-danger">
                不可自动回滚
              </span>
            )}
            {preview.rollback.backupWillBeCreated && (
              <span className="rounded bg-panel-soft px-1.5 py-0.2 text-[10px] text-muted">
                写前备份
              </span>
            )}
          </div>
          <div className="break-words text-ink">{preview.rollback.summary}</div>
        </div>
      </div>
    </section>
  )
}
