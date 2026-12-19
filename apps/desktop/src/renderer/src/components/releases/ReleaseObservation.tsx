import type { ReleaseRecord } from '@shared/api'

interface ReleaseObservationProps {
  observation: NonNullable<ReleaseRecord['observation']>
}

export function ReleaseObservation({ observation }: ReleaseObservationProps) {
  return (
    <span
      className={
        observation.status === 'passed'
          ? 'rounded bg-success/10 px-1 text-[11px] text-success'
          : observation.status === 'failed'
            ? 'rounded bg-danger/10 px-1 text-[11px] text-danger'
            : observation.status === 'interrupted'
              ? 'rounded bg-warn/10 px-1 text-[11px] text-warn'
              : 'rounded bg-canvas px-1 text-[11px] text-muted'
      }
      title={observation.message}
    >
      {observation.status === 'passed'
        ? '观察通过'
        : observation.status === 'failed'
          ? `观察失败${
              observation.recommendation === 'rollback'
                ? '·建议回滚'
                : '·转人工'
            }`
          : observation.status === 'interrupted'
            ? '观察中断'
            : '观察中'}
    </span>
  )
}
