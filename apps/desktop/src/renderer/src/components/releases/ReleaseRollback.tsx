import { Loader2, RotateCcw } from 'lucide-react'

interface ReleaseRollbackActionProps {
  busy: string | null
  onPrepare: () => void
}

export function ReleaseRollbackAction({ busy, onPrepare }: ReleaseRollbackActionProps) {
  return (
    <button
      type="button"
      onClick={onPrepare}
      disabled={busy !== null}
      className="btn btn-secondary ml-auto h-7 px-2 text-[12px]"
    >
      {busy === 'rollback' ? (
        <Loader2 size={12} className="animate-spin" />
      ) : (
        <RotateCcw size={12} />
      )}
      回滚到上一成功版本
    </button>
  )
}
