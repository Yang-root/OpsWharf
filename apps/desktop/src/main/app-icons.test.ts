import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { loadImage } from '@napi-rs/canvas'

const read = (suffix: string) => readFileSync('resources/icons/opswharf.' + suffix)

describe('OpsWharf 图标资源', () => {
  it('ICO 目录中各分辨率可单独解码，常用尺寸与 PNG 同源', async () => {
    const ico = read('ico')
    const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
    expect(ico.readUInt32LE(0)).toBe(65536)
    expect(ico.readUInt16LE(4)).toBe(sizes.length)
    for (const [i, size] of sizes.entries()) {
      const entry = 6 + i * 16
      const start = ico.readUInt32LE(entry + 12)
      const frame = ico.subarray(start, start + ico.readUInt32LE(entry + 8))
      expect(ico[entry] || 256).toBe(size)
      expect(ico[entry + 1] || 256).toBe(size)
      const image = await loadImage(frame)
      expect([image.width, image.height]).toEqual([size, size])
      if (size === 32 || size === 256) expect(frame.equals(read(size + '.png'))).toBe(true)
    }
    for (const size of [512, 1024]) {
      const image = await loadImage(read(size + '.png'))
      expect([image.width, image.height]).toEqual([size, size])
    }
  })
})
