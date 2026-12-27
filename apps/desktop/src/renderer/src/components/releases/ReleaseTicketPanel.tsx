import { Loader2, Plus, RefreshCw, Ticket } from 'lucide-react'
import type { ReleaseApplication, ReleaseTicket } from '@shared/api'
import { ENV_LABEL, formatTime } from './releaseUtils'

const TICKET_STATUS_LABEL: Record<ReleaseTicket['status'], string> = {
  pending: '待审批',
  approved: '已通过',
  rejected: '已驳回',
  used: '已核销',
  expired: '已过期',
  cancelled: '已撤回'
}

interface ReleaseTicketPanelProps {
  apps: ReleaseApplication[]
  tickets: ReleaseTicket[]
  busy: string | null
  applicationId: string
  imageTag: string
  reason: string
  validHours: string
  approver: string
  onClose: () => void
  onApplicationIdChange: (value: string) => void
  onImageTagChange: (value: string) => void
  onReasonChange: (value: string) => void
  onValidHoursChange: (value: string) => void
  onApproverChange: (value: string) => void
  onCreate: () => void
  onRefresh: () => void
  onDecide: (ticket: ReleaseTicket, action: 'approve' | 'reject') => void
  onCancel: (ticket: ReleaseTicket) => void
}

export function ReleaseTicketPanel({
  apps,
  tickets,
  busy,
  applicationId,
  imageTag,
  reason,
  validHours,
  approver,
  onClose,
  onApplicationIdChange,
  onImageTagChange,
  onReasonChange,
  onValidHoursChange,
  onApproverChange,
  onCreate,
  onRefresh,
  onDecide,
  onCancel
}: ReleaseTicketPanelProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <div className="max-h-[85vh] w-[780px] overflow-auto rounded-[28px] border border-line bg-panel p-4 shadow-[var(--app-shadow-pop)]">
        <div className="flex items-center gap-2">
          <Ticket size={14} className="text-brand" />
          <h2 className="text-[13px] font-semibold text-ink">发布审批工单</h2>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
          >
            关闭
          </button>
        </div>
        <p className="mt-1 text-[11px] text-muted">
          生产环境发布、晋升与 Webhook 部署必须关联已通过且未过期的工单；工单按应用与镜像
          tag 绑定，批准后默认 24 小时有效。回滚不消耗工单。
        </p>

        <div className="mt-3 grid grid-cols-[90px_1fr_90px_1fr] items-center gap-x-3 gap-y-2 rounded border border-line bg-canvas p-3 text-[12px]">
          <span className="text-muted">应用</span>
          <select
            value={applicationId}
            onChange={(event) => onApplicationIdChange(event.target.value)}
            className="h-7 rounded border border-line bg-panel px-2"
            aria-label="工单应用"
          >
            <option value="">请选择</option>
            {apps.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}（{ENV_LABEL[item.env]}）
              </option>
            ))}
          </select>
          <span className="text-muted">镜像 tag</span>
          <input
            value={imageTag}
            onChange={(event) => onImageTagChange(event.target.value)}
            placeholder="必须与发布 tag 一致"
            className="h-7 rounded border border-line bg-panel px-2"
            aria-label="工单镜像 tag"
          />
          <span className="text-muted">原因</span>
          <input
            value={reason}
            onChange={(event) => onReasonChange(event.target.value)}
            placeholder="如 修复订单超时缺陷"
            className="h-7 rounded border border-line bg-panel px-2"
            aria-label="工单原因"
          />
          <span className="text-muted">有效期（小时）</span>
          <input
            value={validHours}
            onChange={(event) => onValidHoursChange(event.target.value)}
            className="h-7 w-24 rounded border border-line bg-panel px-2"
            aria-label="工单有效期"
          />
          <span />
          <button
            type="button"
            onClick={onCreate}
            disabled={busy !== null}
            className="btn btn-primary h-7 w-28 px-3 text-[12px]"
          >
            {busy === 'ticket-create' ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Plus size={12} />
            )}
            提交工单
          </button>
          <span className="text-muted">审批人</span>
          <input
            value={approver}
            onChange={(event) => onApproverChange(event.target.value)}
            placeholder="本机用户（用于批准/驳回留痕）"
            className="h-7 rounded border border-line bg-panel px-2"
            aria-label="工单审批人"
          />
        </div>

        <div className="mt-3">
          <div className="mb-1 flex items-center gap-2 text-[12px] font-medium text-ink">
            工单列表
            <span className="text-[11px] font-normal text-muted">{tickets.length}</span>
            <button
              type="button"
              onClick={onRefresh}
              disabled={busy !== null}
              className="btn btn-ghost ml-auto h-6 px-2 text-[11px]"
            >
              <RefreshCw size={11} />
              刷新
            </button>
          </div>
          {tickets.length === 0 ? (
            <p className="text-[12px] text-muted">暂无工单</p>
          ) : (
            <div className="space-y-1">
              {tickets.map((ticket) => (
                <div
                  key={ticket.id}
                  className="flex items-center gap-2 rounded border border-line px-2 py-1.5 text-[11px]"
                >
                  <span
                    className={`w-14 shrink-0 ${
                      ticket.status === 'approved'
                        ? 'text-success'
                        : ticket.status === 'pending'
                          ? 'text-warn'
                          : ticket.status === 'used'
                            ? 'text-brand'
                            : 'text-muted'
                    }`}
                  >
                    {TICKET_STATUS_LABEL[ticket.status]}
                  </span>
                  <span title={ticket.applicationName} className="w-28 shrink-0 truncate">{ticket.applicationName}</span>
                  <span className="w-24 shrink-0 truncate font-mono">{ticket.imageTag}</span>
                  <span title={ticket.reason} className="min-w-0 flex-1 truncate text-muted">
                    {ticket.reason || '无原因'}
                    {ticket.approver ? ` · ${ticket.approver}` : ''}
                  </span>
                  <span className="w-28 shrink-0 text-muted">
                    {ticket.expiresAt
                      ? new Date(ticket.expiresAt).toLocaleString()
                      : formatTime(ticket.createdAt)}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {ticket.status === 'pending' && (
                      <>
                        <button
                          type="button"
                          onClick={() => onDecide(ticket, 'approve')}
                          disabled={busy !== null}
                          className="btn btn-ghost h-6 px-1.5 text-[11px] text-success"
                        >
                          批准
                        </button>
                        <button
                          type="button"
                          onClick={() => onDecide(ticket, 'reject')}
                          disabled={busy !== null}
                          className="btn btn-ghost h-6 px-1.5 text-[11px] text-danger"
                        >
                          驳回
                        </button>
                      </>
                    )}
                    {(ticket.status === 'pending' || ticket.status === 'approved') && (
                      <button
                        type="button"
                        onClick={() => onCancel(ticket)}
                        disabled={busy !== null}
                        className="btn btn-ghost h-6 px-1.5 text-[11px]"
                      >
                        撤回
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
