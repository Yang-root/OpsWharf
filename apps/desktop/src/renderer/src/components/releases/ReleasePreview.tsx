import {
  ArrowUpRight,
  Loader2,
  Pencil,
  Play,
  Rocket,
  RotateCcw,
  Search,
  ShieldCheck,
  Ticket,
  Trash2
} from 'lucide-react'
import type {
  ConnectionSummary,
  ReleaseApplication,
  ReleasePreview as ReleasePreviewData,
  ReleasePromotionPreview,
  ReleasePromotionTarget,
  ReleaseRollbackPreview,
  ReleaseTicket
} from '@shared/api'
import { ChangePreviewFields } from '../deploy/ChangePreview'
import { ENV_LABEL } from './releaseUtils'

interface ReleasePreviewProps {
  selected: ReleaseApplication
  selectedConnection: ConnectionSummary | null
  promotionTargets: ReleasePromotionTarget[]
  activePreview: ReleasePreviewData | ReleaseRollbackPreview | ReleasePromotionPreview | null
  promotion: ReleasePromotionPreview | null
  rollback: ReleaseRollbackPreview | null
  imageTag: string
  approvedTicketsForSelected: ReleaseTicket[]
  effectiveTicketId: string
  prodName: string
  prodReady: boolean
  busy: string | null
  onImageTagChange: (value: string) => void
  onTicketChange: (ticketId: string) => void
  onProdNameChange: (value: string) => void
  onEdit: () => void
  onRemove: () => void
  onPrepare: () => void
  onOpenTickets: (applicationId: string) => void
  onPreparePromotion: (target: ReleasePromotionTarget) => void
  onExecute: () => void
  onClearPreview: () => void
}

export function ReleasePreview({
  selected,
  selectedConnection,
  promotionTargets,
  activePreview,
  promotion,
  rollback,
  imageTag,
  approvedTicketsForSelected,
  effectiveTicketId,
  prodName,
  prodReady,
  busy,
  onImageTagChange,
  onTicketChange,
  onProdNameChange,
  onEdit,
  onRemove,
  onPrepare,
  onOpenTickets,
  onPreparePromotion,
  onExecute,
  onClearPreview
}: ReleasePreviewProps) {
  return (
    <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-[14px] font-semibold text-ink">
            {selected.name}
            <span className="rounded bg-canvas px-1.5 py-0.5 text-[11px] font-normal text-muted">
              {ENV_LABEL[selected.env]}
            </span>
          </h2>
          <p className="mt-1 text-[12px] text-muted">{selected.description || '暂无说明'}</p>
          <p className="mt-1 text-[11px] text-muted">
            {selectedConnection?.name ?? '连接已删除'} · {selected.project} · 制品变量{' '}
            {selected.artifactEnvKey} · 健康检查{' '}
            {selected.health.type === 'http'
              ? selected.health.url
              : 'Compose 服务状态'}
            {selected.autoRollback ? ' · 失败自动回滚' : ''}
            {selected.webhookProd ? ' · Webhook 生产已授权' : ''}
            {selected.tagPatterns.length > 0
              ? ` · tag 白名单 ${selected.tagPatterns.join('、')}`
              : ''}
            {selected.registry
              ? ` · 仓库 ${selected.registry.url}${selected.registry.pull ? '（自动拉取）' : ''}`
              : ''}
            {selected.verifyImages ? ' · 发布前校验镜像 digest' : ''}
            {selected.observation?.enabled
              ? ` · 发布后观察 ${Math.round(selected.observation.windowSec / 60)} 分钟`
              : ''}
            {selected.migrationNote ? ' · 已登记迁移步骤' : ''}
          </p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onEdit}
            className="btn btn-secondary h-7 px-2 text-[12px]"
          >
            <Pencil size={12} />
            编辑
          </button>
          <button
            type="button"
            onClick={onRemove}
            disabled={busy !== null}
            className="btn btn-ghost h-7 px-2 text-[12px] hover:text-danger"
          >
            <Trash2 size={12} />
            删除
          </button>
        </div>
      </div>

      {promotionTargets.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded border border-line bg-canvas px-2 py-1.5 text-[12px]">
          <ArrowUpRight size={12} className="text-brand" />
          <span className="text-muted">晋升：</span>
          {promotionTargets.map((target) => (
            <button
              key={target.application.id}
              type="button"
              onClick={() => onPreparePromotion(target)}
              disabled={busy !== null || !target.sourceRelease}
              className="btn btn-secondary h-6 px-2 text-[11px]"
              title={
                target.sourceRelease
                  ? `源发布 ${target.sourceRelease.imageTag}（部署 v${target.sourceRelease.deployVersion}）`
                  : '源应用还没有成功发布'
              }
            >
              晋升到 {ENV_LABEL[target.application.env]}
              {target.sourceRelease
                ? ` · ${target.sourceRelease.imageTag}`
                : '（无成功发布）'}
            </button>
          ))}
          <span className="text-[11px] text-muted">
            只允许同名应用按 本地 → 测试 → 生产 晋升，目标应用重新预检。
          </span>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
        <span className="text-muted">镜像 tag</span>
        <input
          value={imageTag}
          onChange={(event) => onImageTagChange(event.target.value)}
          placeholder="如 v1.2.3 / 20261211-1"
          className="h-7 w-56 rounded border border-line bg-panel px-2"
          aria-label="镜像 tag"
        />
        {selected.env === 'prod' && (
          <div className="flex items-center gap-1.5">
            <select
              value={effectiveTicketId}
              onChange={(event) => onTicketChange(event.target.value)}
              className="h-7 max-w-[240px] rounded border border-line bg-panel px-2"
              aria-label="审批工单"
            >
              <option value="">选择已通过工单</option>
              {approvedTicketsForSelected.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.imageTag} · {item.approver || '本机用户'} ·{' '}
                  {item.expiresAt ? new Date(item.expiresAt).toLocaleString() : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => onOpenTickets(selected.id)}
              className="btn btn-ghost h-7 px-2 text-[11px]"
            >
              <Ticket size={11} />
              申请工单
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={onPrepare}
          disabled={busy !== null}
          className="btn btn-secondary h-7 px-3 text-[12px]"
        >
          {busy === 'preview' ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <Search size={12} />
          )}
          预检
        </button>
        <span className="text-[11px] text-muted">
          预检会校验 Compose、端口与磁盘；结果 60 秒内一次性有效。
        </span>
      </div>

      {activePreview && (
        <div className="mt-3 rounded border border-brand/30 bg-brand-soft/40 p-3">
          <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
            {promotion ? (
              <ArrowUpRight size={13} className="text-brand" />
            ) : rollback ? (
              <RotateCcw size={13} className="text-brand" />
            ) : (
              <Rocket size={13} className="text-brand" />
            )}
            {promotion
              ? `晋升预览 · ${ENV_LABEL[promotion.sourceEnv]} → ${ENV_LABEL[promotion.env]}`
              : rollback
                ? `回滚预览 · 目标部署 v${rollback.targetDeployVersion}`
                : '发布预览'}
          </div>
          <ChangePreviewFields value={activePreview} />
          <div className="mt-2 grid grid-cols-[84px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[12px]">
            <span className="text-muted">应用</span>
            <span>{activePreview.applicationName}</span>
            <span className="text-muted">镜像 tag</span>
            <span>{activePreview.imageTag}</span>
            {promotion && (
              <>
                <span className="text-muted">晋升来源</span>
                <span>
                  {promotion.sourceApplicationName}（
                  {ENV_LABEL[promotion.sourceEnv]}）· 发布{' '}
                  {promotion.promotionOf.slice(0, 8)}
                </span>
              </>
            )}
            {activePreview.ticketId && (
              <>
                <span className="text-muted">审批工单</span>
                <span className="font-mono text-[11px]">
                  {activePreview.ticketId.slice(0, 8)}
                </span>
              </>
            )}
          </div>
          {activePreview.artifactChecks.length > 0 && (
            <div className="mt-2 space-y-0.5 text-[11px]">
              {activePreview.artifactChecks.map((item) => (
                <div key={item.image} className="flex items-center gap-2">
                  <ShieldCheck
                    size={11}
                    className={
                      item.status === 'missing' ? 'text-danger' : 'text-success'
                    }
                  />
                  <span className="break-all">{item.image}</span>
                  <span className="text-muted">{item.detail}</span>
                  {item.digest && (
                    <span className="font-mono text-muted">
                      {item.digest.slice(0, 19)}…
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          {activePreview.precheck && (
            <div className="mt-2 rounded border border-line bg-canvas/60 p-2 text-[11px]">
              <div className="flex items-center gap-2">
                <span className="font-medium text-ink">发布前检查</span>
                <span
                  className={
                    activePreview.precheck.gate === 'allow'
                      ? 'rounded bg-success/10 px-1 text-success'
                      : activePreview.precheck.gate === 'stop'
                        ? 'rounded bg-danger/10 px-1 text-danger'
                        : 'rounded bg-warn/10 px-1 text-warn'
                  }
                >
                  {activePreview.precheck.gate === 'allow'
                    ? '放行'
                    : activePreview.precheck.gate === 'stop'
                      ? '停止'
                      : '需人工判断'}
                </span>
                {activePreview.precheck.baseline?.latencyMs != null && (
                  <span className="text-muted">
                    HTTP 基线 {activePreview.precheck.baseline.httpStatus ?? '-'} ·{' '}
                    {activePreview.precheck.baseline.latencyMs}ms
                  </span>
                )}
                <span className="ml-auto text-muted">
                  {activePreview.precheck.durationMs}ms
                </span>
              </div>
              <ul className="mt-1 space-y-0.5">
                {activePreview.precheck.items.map((item) => (
                  <li key={item.id} className="flex items-start gap-1.5">
                    <span
                      className={
                        item.status === 'blocked'
                          ? 'text-danger'
                          : item.status === 'manual'
                            ? 'text-warn'
                            : item.status === 'warn'
                              ? 'text-warn'
                              : 'text-success'
                      }
                    >
                      {item.status === 'pass'
                        ? '通过'
                        : item.status === 'warn'
                          ? '警告'
                          : item.status === 'blocked'
                            ? '停止'
                            : '人工'}
                    </span>
                    <span className="text-muted">{item.label}</span>
                    <span className="min-w-0 break-all">{item.detail}</span>
                  </li>
                ))}
              </ul>
              {activePreview.precheck.gate !== 'allow' && (
                <p className="mt-1 text-muted">
                  {activePreview.precheck.gate === 'stop'
                    ? '存在停止项，确认发布已禁用；请先处理目标机容量或端口冲突。'
                    : '存在需人工判断项，确认后将记录检查结果并继续发布。'}
                </p>
              )}
            </div>
          )}
          {activePreview.env === 'prod' && (
            <input
              value={prodName}
              onChange={(event) => onProdNameChange(event.target.value)}
              placeholder={`生产连接需输入连接名：${activePreview.connectionName}`}
              className="mt-2 h-7 w-full rounded border border-line bg-panel px-2 text-[12px]"
              aria-label="生产连接名确认"
            />
          )}
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={onExecute}
              disabled={
                busy !== null ||
                !prodReady ||
                activePreview.precheck?.gate === 'stop'
              }
              title={
                activePreview.precheck?.gate === 'stop'
                  ? '发布前检查存在停止项，不能执行'
                  : undefined
              }
              className="btn btn-primary h-7 px-3 text-[12px]"
            >
              {busy === 'execute' ? (
                <Loader2 size={12} className="animate-spin" />
              ) : promotion ? (
                <ArrowUpRight size={12} />
              ) : rollback ? (
                <RotateCcw size={12} />
              ) : (
                <Play size={12} />
              )}
              {promotion ? '确认晋升' : rollback ? '确认回滚' : '确认发布'}
            </button>
            <button
              type="button"
              onClick={onClearPreview}
              className="btn btn-ghost h-7 px-2 text-[12px]"
            >
              取消
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
