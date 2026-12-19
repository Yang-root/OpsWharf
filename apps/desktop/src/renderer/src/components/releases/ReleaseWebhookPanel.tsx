import { Copy, Loader2, RefreshCw, Webhook } from 'lucide-react'
import type { ReleaseWebhookConfig, ReleaseWebhookLogEntry } from '@shared/api'
import { ENV_LABEL, formatTime } from './releaseUtils'

interface ReleaseWebhookPanelProps {
  config: ReleaseWebhookConfig | null
  enabled: boolean
  port: string
  remote: boolean
  hmacSecret: string
  clearHmac: boolean
  logs: ReleaseWebhookLogEntry[]
  busy: string | null
  onClose: () => void
  onEnabledChange: (value: boolean) => void
  onPortChange: (value: string) => void
  onRemoteChange: (value: boolean) => void
  onHmacSecretChange: (value: string) => void
  onClearHmacChange: (value: boolean) => void
  onSave: () => void
  onCopyToken: () => void
  onRotateToken: () => void
}

export function ReleaseWebhookPanel({
  config,
  enabled,
  port,
  remote,
  hmacSecret,
  clearHmac,
  logs,
  busy,
  onClose,
  onEnabledChange,
  onPortChange,
  onRemoteChange,
  onHmacSecretChange,
  onClearHmacChange,
  onSave,
  onCopyToken,
  onRotateToken
}: ReleaseWebhookPanelProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <div className="max-h-[85vh] w-[700px] overflow-auto rounded-[28px] border border-line bg-panel p-4 shadow-[var(--app-shadow-pop)]">
        <div className="flex items-center gap-2">
          <Webhook size={14} className="text-brand" />
          <h2 className="text-[13px] font-semibold text-ink">CI/CD Webhook</h2>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
          >
            关闭
          </button>
        </div>
        <p className="mt-1 text-[11px] text-muted">
          默认仅监听 127.0.0.1；开启远程访问后监听 0.0.0.0，且必须配置 HMAC 密钥。请求头{' '}
          `x-release-token`；配置 HMAC 后还需 `x-release-signature: sha256=...` 与
          `x-release-timestamp`（±5 分钟）。`POST /api/release/webhook` body 为{' '}
          {'{ "applicationId": "...", "imageTag": "...", "action": "deploy|rollback", "ticketId": "..." }'}；
          `GET /api/release/status?releaseId=...` 查询结果。生产应用需开启「允许 Webhook
          生产发布」，部署还需已通过工单，并仍受冻结窗口约束。
        </p>

        <div className="mt-3 grid grid-cols-[80px_1fr] items-center gap-x-3 gap-y-2 text-[12px]">
          <span className="text-muted">启用</span>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => onEnabledChange(event.target.checked)}
              aria-label="启用 Webhook"
            />
            <span className="text-muted">
              {remote ? '监听 0.0.0.0（远程）' : '监听 127.0.0.1（本机）'}
            </span>
          </label>
          <span className="text-muted">端口</span>
          <input
            value={port}
            onChange={(event) => onPortChange(event.target.value)}
            className="h-7 w-28 rounded border border-line bg-panel px-2"
            aria-label="Webhook 端口"
          />
          <span className="text-muted">远程访问</span>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={remote}
              onChange={(event) => onRemoteChange(event.target.checked)}
              aria-label="允许远程访问"
            />
            <span className="text-warn">
              监听 0.0.0.0，必须配置 HMAC 密钥；请确认网络边界与防火墙
            </span>
          </label>
          <span className="text-muted">HMAC 密钥</span>
          <div className="flex min-w-0 items-center gap-1.5">
            <input
              type="password"
              value={hmacSecret}
              onChange={(event) => onHmacSecretChange(event.target.value)}
              placeholder={
                config?.hasHmacSecret
                  ? '已配置，留空保持；输入新值可轮换'
                  : '至少 16 个字符'
              }
              className="h-7 min-w-0 flex-1 rounded border border-line bg-panel px-2"
              aria-label="HMAC 密钥"
            />
            {config?.hasHmacSecret && (
              <label className="flex shrink-0 items-center gap-1 text-[11px] text-muted">
                <input
                  type="checkbox"
                  checked={clearHmac}
                  onChange={(event) => onClearHmacChange(event.target.checked)}
                  aria-label="清除 HMAC 密钥"
                />
                清除
              </label>
            )}
          </div>
          <span className="text-muted">令牌</span>
          <div className="flex min-w-0 items-center gap-1.5">
            <input
              readOnly
              value={config?.token ?? ''}
              className="h-7 min-w-0 flex-1 rounded border border-line bg-canvas px-2 font-mono text-[11px]"
              aria-label="Webhook 令牌"
            />
            <button
              type="button"
              onClick={onCopyToken}
              className="btn btn-ghost h-7 shrink-0 px-2 text-[11px]"
            >
              <Copy size={11} />
              复制
            </button>
            <button
              type="button"
              onClick={onRotateToken}
              disabled={busy !== null}
              className="btn btn-ghost h-7 shrink-0 px-2 text-[11px]"
            >
              <RefreshCw size={11} />
              重置
            </button>
          </div>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={onSave}
            disabled={busy !== null}
            className="btn btn-primary h-7 px-3 text-[12px]"
          >
            {busy === 'webhook-save' ? <Loader2 size={12} className="animate-spin" /> : null}
            保存设置
          </button>
          <span className="text-[11px] text-muted">
            配置变更立即生效；应用退出时自动关闭监听。
          </span>
        </div>

        <div className="mt-4">
          <div className="mb-1 flex items-center gap-2 text-[12px] font-medium text-ink">
            最近触发
            <span className="text-[11px] font-normal text-muted">{logs.length}</span>
          </div>
          {logs.length === 0 ? (
            <p className="text-[12px] text-muted">暂无触发记录</p>
          ) : (
            <div className="space-y-1">
              {logs.map((item, index) => (
                <div
                  key={`${item.at}-${index}`}
                  className="flex items-center gap-2 text-[11px]"
                >
                  <span className="w-32 shrink-0 text-muted">{formatTime(item.at)}</span>
                  <span className="w-32 shrink-0 truncate">
                    {item.applicationName}（{ENV_LABEL[item.env]}）
                  </span>
                  <span className="w-12 shrink-0 text-muted">
                    {item.action === 'rollback' ? '回滚' : '发布'}
                  </span>
                  <span className="w-20 shrink-0 truncate">{item.imageTag}</span>
                  <span
                    className={`w-12 shrink-0 ${
                      item.result === 'success'
                        ? 'text-success'
                        : item.result === 'failed'
                          ? 'text-danger'
                          : 'text-warn'
                    }`}
                  >
                    {item.result === 'success'
                      ? '成功'
                      : item.result === 'failed'
                        ? '失败'
                        : '拒绝'}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted">{item.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
