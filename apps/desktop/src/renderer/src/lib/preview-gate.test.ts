import { describe, expect, it, vi } from 'vitest'
import type { DeployPreview, ReleasePreview } from '../../../shared/api'
import { PreviewGate } from './preview-gate'

function preview(): DeployPreview {
  return { previewId: 'd', expiresAt: new Date(Date.now() + 30000).toISOString(),
    connectionId: 'host', project: 'shop', env: 'test' } as DeployPreview
}

describe('部署确认', () => {
  it('切换主机后旧响应到达，即使改回原目标也不能提交', () => {
    const gate = new PreviewGate()
    const first = gate.reset()
    const value = preview()
    gate.reset()
    const last = gate.reset()
    const fresh = preview()
    expect(gate.accept(last, fresh)).toBe(true)
    expect(gate.accept(first, value)).toBe(false)
    expect(gate.consume(value)).toBe(false)
    expect(gate.consume(fresh)).toBe(true)
  })
  it('确认后响应中断、重复点击均不能重新消费', async () => {
    const gate = new PreviewGate()
    const value = preview()
    gate.accept(gate.reset(), value)
    const send = vi.fn().mockRejectedValue(Error('断开'))
    const submit = async () => { if (gate.consume(value)) await send() }
    await Promise.allSettled([submit(), submit()])
    await submit()
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('改动后旧预览不能执行', () => {
    const gate = new PreviewGate()
    const value = preview()
    gate.accept(gate.reset(), value)
    gate.reset()
    expect(gate.consume(value)).toBe(false)
  })
  it('拒绝过期、错误时间和内外目标不一致', () => {
    const gate = new PreviewGate()
    const d = preview()
    const release = { ...d, previewId: 'r', deployPreview: { ...d } } as unknown as ReleasePreview
    expect(gate.accept(gate.reset(), { ...d, expiresAt: 'invalid' })).toBe(false)
    expect(gate.accept(gate.reset(), { ...release, connectionId: 'other' })).toBe(false)
    expect(gate.accept(gate.reset(), release)).toBe(true)
    release.deployPreview.expiresAt = '2000-01-01'
    expect(gate.consume(release)).toBe(false)
  })
})
