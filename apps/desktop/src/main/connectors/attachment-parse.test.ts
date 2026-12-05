import { describe, expect, it } from 'vitest'
import {
  classifyAttachment,
  formatBytes,
  isImageContent,
  isTextContent,
  kindByExtension,
  truncateText
} from './attachment-parse'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])

describe('kindByExtension', () => {
  it('大小写与多级扩展名', () => {
    expect(kindByExtension('AUTH.LOG')).toBe('text')
    expect(kindByExtension('dump.SQL')).toBe('text')
    expect(kindByExtension('shot.PNG')).toBe('image')
    expect(kindByExtension('report.pdf')).toBe('document')
    expect(kindByExtension('archive.tar.gz')).toBe('unsupported')
    expect(kindByExtension('noext')).toBe('unsupported')
  })
})

describe('isTextContent', () => {
  it('普通文本通过，含 NUL 拒绝', () => {
    expect(isTextContent(Buffer.from('line1\nline2\n'))).toBe(true)
    expect(isTextContent(Buffer.from([0x61, 0x00, 0x62]))).toBe(false)
  })

  it('大量替换字符判为非 UTF-8', () => {
    const binary = Buffer.from([0xff, 0xfe, 0x81, 0x82, 0x83, 0x84, 0x85, 0x86])
    expect(isTextContent(binary)).toBe(false)
  })
})

describe('isImageContent', () => {
  it('按扩展名校验魔数', () => {
    expect(isImageContent(PNG, 'a.png')).toBe(true)
    expect(isImageContent(PNG, 'a.jpg')).toBe(false)
    expect(isImageContent(JPEG, 'a.jpeg')).toBe(true)
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])
    expect(isImageContent(webp, 'a.webp')).toBe(true)
  })
})

describe('classifyAttachment', () => {
  it('拒绝不支持的格式，接受 PDF / DOCX（039）', () => {
    expect(classifyAttachment('run.exe', Buffer.from('MZ')).ok).toBe(false)
    expect(classifyAttachment('report.pdf', Buffer.from('%PDF-1.7')).ok).toBe(true)
    expect(classifyAttachment('report.pdf', Buffer.from('hello')).ok).toBe(false)
    expect(classifyAttachment('old.doc', Buffer.from([0xd0, 0xcf])).ok).toBe(false)
  })

  it('二进制伪装成 .log 被拒绝', () => {
    const disguised = Buffer.from([0x4d, 0x5a, 0x00, 0x01, 0x02])
    const result = classifyAttachment('app.log', disguised)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('不是文本文件')
  })

  it('图片后缀伪造被拒绝', () => {
    expect(classifyAttachment('fake.png', Buffer.from('not a png')).ok).toBe(false)
  })

  it('正常文本与图片通过', () => {
    expect(classifyAttachment('auth.log', Buffer.from('failed password\n')).ok).toBe(true)
    expect(classifyAttachment('shot.png', PNG).ok).toBe(true)
  })
})

describe('truncateText', () => {
  it('未超限时全量返回', () => {
    const result = truncateText('a\nb\nc')
    expect(result.truncated).toBe(false)
    expect(result.text).toBe('a\nb\nc')
    expect(result.detail).toContain('已读取全部')
  })

  it('按行数截断', () => {
    const text = Array.from({ length: 10 }, (_, i) => `line${i}`).join('\n')
    const result = truncateText(text, 10_000, 3)
    expect(result.truncated).toBe(true)
    expect(result.text.split('\n')).toHaveLength(3)
    expect(result.detail).toContain('共 10 行')
  })

  it('按字节截断且不切半多字节字符', () => {
    const text = '中'.repeat(100) // 每个 3 字节
    const result = truncateText(text, 10)
    expect(result.truncated).toBe(true)
    // 10 字节只能容纳 3 个完整字符（9 字节），不得出现 U+FFFD
    expect(result.text).toBe('中'.repeat(3))
    expect(result.text).not.toContain('\ufffd')
  })
})

describe('formatBytes', () => {
  it('三级单位', () => {
    expect(formatBytes(512)).toBe('512B')
    expect(formatBytes(2048)).toBe('2.0KB')
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0MB')
  })
})
