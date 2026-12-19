import { Loader2, Plus, Snowflake } from 'lucide-react'
import type { Environment, ReleaseFreezeWindow } from '@shared/api'
import { ENV_LABEL, ENV_ORDER, WEEKDAY_LABEL } from './releaseUtils'

export interface FreezeDraft {
  id: string | null
  env: Environment
  weekdays: number[]
  startTime: string
  endTime: string
  reason: string
  enabled: boolean
}

function toFreezeDraft(window: ReleaseFreezeWindow | null): FreezeDraft {
  if (!window) {
    return {
      id: null,
      env: 'prod',
      weekdays: [1, 2, 3, 4, 5],
      startTime: '02:00',
      endTime: '06:00',
      reason: '',
      enabled: true
    }
  }
  return {
    id: window.id,
    env: window.env,
    weekdays: [...window.weekdays],
    startTime: window.startTime,
    endTime: window.endTime,
    reason: window.reason,
    enabled: window.enabled
  }
}

interface ReleaseFreezePanelProps {
  windows: ReleaseFreezeWindow[]
  draft: FreezeDraft | null
  busy: string | null
  onClose: () => void
  onDraftChange: (draft: FreezeDraft | null) => void
  onSave: () => void
  onRemove: (target: ReleaseFreezeWindow) => void
}

export function ReleaseFreezePanel({
  windows,
  draft,
  busy,
  onClose,
  onDraftChange,
  onSave,
  onRemove
}: ReleaseFreezePanelProps) {
  const updateDraft = (patch: Partial<FreezeDraft>): void => {
    if (!draft) return
    onDraftChange({ ...draft, ...patch })
  }

  const toggleWeekday = (day: number): void => {
    if (!draft) return
    const exists = draft.weekdays.includes(day)
    onDraftChange({
      ...draft,
      weekdays: exists
        ? draft.weekdays.filter((item) => item !== day)
        : [...draft.weekdays, day].sort((a, b) => a - b)
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <div className="max-h-[85vh] w-[700px] overflow-auto rounded-[28px] border border-line bg-panel p-4 shadow-[var(--app-shadow-pop)]">
        <div className="flex items-center gap-2">
          <Snowflake size={14} className="text-brand" />
          <h2 className="text-[13px] font-semibold text-ink">发布冻结窗口</h2>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
          >
            关闭
          </button>
        </div>
        <p className="mt-1 text-[11px] text-muted">
          冻结时段内该环境的发布、回滚、晋升、自动回滚与 Webhook 都会被拒绝；开始时间晚于结束时间表示跨午夜。
        </p>

        <div className="mt-3 space-y-1">
          {windows.length === 0 && (
            <p className="text-[12px] text-muted">暂无冻结窗口</p>
          )}
          {windows.map((item) => (
            <div
              key={item.id}
              className="flex items-center gap-2 rounded border border-line px-2 py-1.5 text-[12px]"
            >
              <span
                className={`w-10 shrink-0 ${item.enabled ? 'text-ink' : 'text-muted line-through'}`}
              >
                {ENV_LABEL[item.env]}
              </span>
              <span className="shrink-0 text-muted">
                {item.weekdays.map((day) => WEEKDAY_LABEL[day]).join('、')}{' '}
                {item.startTime}-{item.endTime}
              </span>
              <span className="truncate text-muted">{item.reason || '无说明'}</span>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => onDraftChange(toFreezeDraft(item))}
                  className="btn btn-ghost h-6 px-1.5 text-[11px]"
                >
                  编辑
                </button>
                <button
                  type="button"
                  onClick={() => onRemove(item)}
                  disabled={busy !== null}
                  className="btn btn-ghost h-6 px-1.5 text-[11px] hover:text-danger"
                >
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>

        {draft ? (
          <div className="mt-3 rounded border border-line bg-canvas p-3">
            <div className="grid grid-cols-[70px_1fr] items-center gap-x-3 gap-y-2 text-[12px]">
              <span className="text-muted">环境</span>
              <select
                value={draft.env}
                onChange={(event) => updateDraft({ env: event.target.value as Environment })}
                className="h-7 w-28 rounded border border-line bg-panel px-2"
                aria-label="冻结环境"
              >
                {ENV_ORDER.map((env) => (
                  <option key={env} value={env}>
                    {ENV_LABEL[env]}
                  </option>
                ))}
              </select>
              <span className="text-muted">星期</span>
              <div className="flex flex-wrap gap-1">
                {WEEKDAY_LABEL.map((label, day) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => toggleWeekday(day)}
                    className={`h-6 rounded border px-1.5 text-[11px] ${
                      draft.weekdays.includes(day)
                        ? 'border-brand bg-brand-soft text-brand'
                        : 'border-line text-muted'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="text-muted">时段</span>
              <div className="flex items-center gap-2">
                <input
                  type="time"
                  value={draft.startTime}
                  onChange={(event) => updateDraft({ startTime: event.target.value })}
                  className="h-7 w-28 rounded border border-line bg-panel px-2"
                  aria-label="冻结开始时间"
                />
                <span className="text-muted">至</span>
                <input
                  type="time"
                  value={draft.endTime}
                  onChange={(event) => updateDraft({ endTime: event.target.value })}
                  className="h-7 w-28 rounded border border-line bg-panel px-2"
                  aria-label="冻结结束时间"
                />
              </div>
              <span className="text-muted">原因</span>
              <input
                value={draft.reason}
                onChange={(event) => updateDraft({ reason: event.target.value })}
                placeholder="如 双十一大促封网"
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="冻结原因"
              />
              <span className="text-muted">启用</span>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(event) => updateDraft({ enabled: event.target.checked })}
                  aria-label="启用冻结窗口"
                />
                <span className="text-muted">保存后立即生效</span>
              </label>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={onSave}
                disabled={busy !== null}
                className="btn btn-primary h-7 px-3 text-[12px]"
              >
                {busy === 'freeze-save' ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : null}
                保存窗口
              </button>
              <button
                type="button"
                onClick={() => onDraftChange(null)}
                className="btn btn-ghost h-7 px-2 text-[12px]"
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onDraftChange(toFreezeDraft(null))}
            className="btn btn-secondary mt-3 h-7 px-3 text-[12px]"
          >
            <Plus size={12} />
            新增冻结窗口
          </button>
        )}
      </div>
    </div>
  )
}
