import { describe, expect, it } from 'vitest'
import { buildPromptBlocks, shouldRetryWithoutImages, toPromptImage, type PromptImage } from './prompt-blocks'

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG = Buffer.from(PNG_BASE64, 'base64')

function image(data = PNG_BASE64, mimeType: PromptImage['mimeType'] = 'image/png'): PromptImage {
  return { mimeType, data }
}

describe('toPromptImage', () => {
  it('1×1 PNG 通过且 base64 canonical', () => {
    const result = toPromptImage('shot.png', PNG)
    expect(result.mimeType).toBe('image/png')
    expect(Buffer.from(result.data, 'base64').toString('base64')).toBe(result.data)
  })

  it('拒绝非白名单格式与伪装图片', () => {
    expect(() => toPromptImage('shot.bmp', Buffer.from('BM'))).toThrow('不支持的图片格式')
    expect(() => toPromptImage('fake.png', Buffer.from('not a png'))).toThrow('已损坏')
  })

  it('拒绝超过 5MB 与空文件', () => {
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)])
    expect(() => toPromptImage('big.png', big)).toThrow('超过 5MB')
    expect(() => toPromptImage('empty.png', Buffer.alloc(0))).toThrow('内容为空')
  })
})

describe('buildPromptBlocks', () => {
  it('能力支持时顺序为：附件文本 → 图片 → 问题', () => {
    const { blocks, skippedImages } = buildPromptBlocks({
      text: '这是什么错误？',
      attachmentTexts: ['【附件 1】auth.log\n日志正文'],
      images: [image()],
      imageInput: true
    })

    expect(skippedImages).toBe(0)
    expect(blocks.map((block) => block.type)).toEqual(['text', 'image', 'text'])
    expect(blocks[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
    expect(blocks[2]).toMatchObject({ type: 'text', text: '这是什么错误？' })
  })

  it('能力不支持时不构造图片块，并追加跳过说明', () => {
    const { blocks, skippedImages } = buildPromptBlocks({
      text: '看图',
      attachmentTexts: [],
      images: [image(), image()],
      imageInput: false
    })

    expect(skippedImages).toBe(2)
    expect(blocks.some((block) => block.type === 'image')).toBe(false)
    expect(blocks[0]).toMatchObject({ type: 'text' })
    expect((blocks[0] as { text: string }).text).toContain('已跳过 2 张图片')
  })

  it('无图片时与改造前一致（单 text 块）', () => {
    const { blocks } = buildPromptBlocks({ text: '查一下', attachmentTexts: [], images: [], imageInput: true })
    expect(blocks).toEqual([{ type: 'text', text: '查一下' }])
  })
})

describe('shouldRetryWithoutImages', () => {
  it('图片类错误且确实带了图片才重试', () => {
    expect(shouldRetryWithoutImages('model "deepseek-v4-pro" does not declare image input', 1)).toBe(true)
    expect(shouldRetryWithoutImages('inline image prompts were not advertised', 1)).toBe(true)
    expect(shouldRetryWithoutImages('inline image prompts were not advertised', 0)).toBe(false)
  })

  it('鉴权、配额、超时不重试', () => {
    expect(shouldRetryWithoutImages('invalid api key', 2)).toBe(false)
    expect(shouldRetryWithoutImages('rate limit exceeded', 2)).toBe(false)
    expect(shouldRetryWithoutImages('请求超时', 2)).toBe(false)
  })

  it('与图片无关的业务错误不重试', () => {
    expect(shouldRetryWithoutImages('连接不存在', 1)).toBe(false)
  })
})
