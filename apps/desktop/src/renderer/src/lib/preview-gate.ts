import type { DeployPreview, ReleasePreview } from '../../../shared/api'

export type ChangePreview = DeployPreview | ReleasePreview

export function expiresAt(p: ChangePreview) {
  const outer = Date.parse(p.expiresAt)
  return 'deployPreview' in p ? Math.min(outer, Date.parse(p.deployPreview.expiresAt)) : outer
}

/** 编辑后即使改回原值，也必须重新请求。消费先于 IPC，不依赖 React 重渲染时机。 */
export class PreviewGate {
  private generation = 0
  private ready?: ChangePreview

  reset() {
    this.ready = undefined
    return ++this.generation
  }

  current(token: number) { return token === this.generation }

  accept(token: number, value: ChangePreview) {
    if (!this.current(token) || !(expiresAt(value) > Date.now())) return false
    if ('deployPreview' in value) {
      const d = value.deployPreview
      if (d.connectionId !== value.connectionId || d.env !== value.env ||
          d.connectionName !== value.connectionName || d.project !== value.project) return false
    }
    this.ready = value
    return true
  }

  consume(value: ChangePreview) {
    if (this.ready !== value) return false
    this.reset()
    return expiresAt(value) > Date.now()
  }
}
