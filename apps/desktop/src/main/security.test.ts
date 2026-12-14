import { describe, expect, it } from 'vitest'
import { appOrigins, isTrustedUrl, rendererEntryPath } from './security'

const DEV = ['http://localhost:5173']
const FILE = ['file:///app/out/renderer/index.html']

describe('isTrustedUrl', () => {
  it('接受 dev server 的同源地址', () => {
    for (const url of [
      'http://localhost:5173',
      'http://localhost:5173/',
      'http://localhost:5173/index.html?x=1',
      'http://localhost:5173/#/a'
    ]) {
      expect(isTrustedUrl(url, DEV)).toBe(true)
    }
  })

  it('拒绝前缀伪装与相似端口', () => {
    for (const url of [
      'http://localhost:5173.evil.com',
      'http://localhost:51730',
      'https://localhost:5173',
      'http://evil.com/http://localhost:5173'
    ]) {
      expect(isTrustedUrl(url, DEV)).toBe(false)
    }
  })

  it('接受打包后的 renderer 文件', () => {
    expect(isTrustedUrl('file:///app/out/renderer/index.html', FILE)).toBe(true)
    expect(isTrustedUrl('file:///app/out/renderer/index.html?x=1', FILE)).toBe(true)
  })

  it('忽略 Windows 盘符大小写差异', () => {
    const lower = ['file:///g:/app/out/renderer/index.html']
    const upper = ['file:///G:/app/out/renderer/index.html']
    expect(isTrustedUrl('file:///G:/app/out/renderer/index.html', lower)).toBe(true)
    expect(isTrustedUrl('file:///g:/app/out/renderer/index.html', upper)).toBe(true)
    expect(isTrustedUrl('file:///g:/app/out/renderer/index.html.bak', lower)).toBe(false)
  })

  it('拒绝其他文件与空值', () => {
    expect(isTrustedUrl('file:///etc/passwd', FILE)).toBe(false)
    expect(isTrustedUrl('', FILE)).toBe(false)
    expect(isTrustedUrl('https://example.com', [])).toBe(false)
  })
})

describe('appOrigins', () => {
  it('优先使用 dev server，并去掉结尾斜杠', () => {
    expect(appOrigins('/app/out/renderer/index.html', 'http://localhost:5173/')).toEqual([
      'http://localhost:5173'
    ])
  })

  it('打包形态使用 file URL', () => {
    const origins = appOrigins('/app/out/renderer/index.html')
    expect(origins).toHaveLength(1)
    expect(origins[0].startsWith('file://')).toBe(true)
    expect(isTrustedUrl(origins[0], origins)).toBe(true)
  })
})

describe('rendererEntryPath', () => {
  it('与 loadFile 使用同一相对路径', () => {
    expect(rendererEntryPath('/app/out/main').replace(/\\/g, '/')).toMatch(/\/out\/renderer\/index\.html$/)
  })
})
