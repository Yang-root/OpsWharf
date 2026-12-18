import { countProgress, type ProgressListener } from '../../shared/task-progress'

/** 进度观察独立于动作、落盘和错误处理。 */
export function observeProgress(listener: ProgressListener | undefined, planned: number) {
  return (completed: Parameters<typeof countProgress>[0], total = planned) => {
    if (!listener) return
    try {
      listener(countProgress(completed, total))
    } catch {
      // 窗口可能已经关闭。不能以观察者异常触发重试或中断已获批动作。
    }
  }
}
