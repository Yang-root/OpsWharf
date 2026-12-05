import { useUiStore, type Confirmation, type Toast } from '../stores/ui.store'

let queue: Promise<unknown> = Promise.resolve()
let toastId = 0

/** 确认请求排队，避免异步操作覆盖另一个尚未回答的弹窗。 */
export function confirmAction(options: Omit<Confirmation, 'resolve'>): Promise<boolean> {
  const result = queue.then(() => new Promise<boolean>((resolve) => {
    useUiStore.setState({
      confirmation: {
        ...options,
        resolve: (accepted) => {
          useUiStore.setState({ confirmation: null })
          resolve(accepted)
        }
      }
    })
  }))
  queue = result.catch(() => undefined)
  return result
}

export function notify(message: string, kind: Toast['kind'] = 'success'): void {
  useUiStore.setState({ toast: { id: ++toastId, message, kind } })
}
