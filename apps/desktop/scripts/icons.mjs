import { readFile, writeFile } from 'node:fs/promises'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const file = name => new URL('../resources/icons/opswharf.' + name, import.meta.url)
const svg = await readFile(file('svg'))
const original = await loadImage(svg)
const sizes = [16,20,24,32,40,48,64,96,128,256,512,1024]
const images = []
for (const size of sizes) {
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(original, 0, 0, size, size)
  const data = canvas.toBuffer('image/png')
  if ([32,256,512,1024].includes(size)) await writeFile(file(size + '.png'), data)
  if (size <= 256) images.push({ size, data })
}

// ICO 各帧独立存为 PNG，目录中 256 像素用 0 表示。
const header = Buffer.alloc(6 + 16 * images.length)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(images.length, 4)
let offset = header.length
images.forEach(({size, data}, i) => {
  const entry = 6 + i * 16
  header[entry] = header[entry + 1] = size % 256
  header.writeUInt16LE(1, entry + 4)
  header.writeUInt16LE(32, entry + 6)
  header.writeUInt32LE(data.length, entry + 8)
  header.writeUInt32LE(offset, entry + 12)
  offset += data.length
})
await writeFile(file('ico'), Buffer.concat([header, ...images.map(i => i.data)]))
