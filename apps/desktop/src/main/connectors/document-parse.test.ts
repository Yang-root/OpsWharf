import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { isPdfBytes, isZipBytes, parseDocument, renderPdfPages } from './document-parse'
import { classifyAttachment } from './attachment-parse'

/** 构造最小可解析 PDF：单页单行文本。 */
function buildPdf(text: string): Buffer {
  const content = text === 'scan' ? 'q 500 0 0 700 0 0 cm BI /W 2 /H 2 /BPC 8 /CS /RGB ID abcdefghijkl EI Q' : text ? `BT /F1 12 Tf 72 720 Td (${text}) Tj ET` : ''
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n'
  ]

  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const object of objects) {
    offsets.push(pdf.length)
    pdf += object
  }
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

/** 构造最小 DOCX：单段落。 */
async function buildDocx(text: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  )
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('魔数与类型判定', () => {
  it('识别 PDF 与 zip 容器', () => {
    expect(isPdfBytes(Buffer.from('%PDF-1.4'))).toBe(true)
    expect(isPdfBytes(Buffer.from('not-pdf'))).toBe(false)
    expect(isZipBytes(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true)
    expect(isZipBytes(Buffer.from('pk'))).toBe(false)
  })

  it('classifyAttachment 接受 pdf/docx，拒绝伪内容与 .doc', () => {
    expect(classifyAttachment('方案.pdf', Buffer.from('%PDF-1.7')).ok).toBe(true)
    expect(classifyAttachment('方案.pdf', Buffer.from('hello')).ok).toBe(false)
    expect(classifyAttachment('方案.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14])).ok).toBe(true)
    const doc = classifyAttachment('旧文档.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))
    expect(doc.ok).toBe(false)
    expect(doc.error).toContain('另存为 .docx')
  })
})

describe('parseDocument · PDF', () => {
  it('提取正文并保留页码标记', async () => {
    const result = await parseDocument('report.pdf', buildPdf('disk full on web-01'))
    expect(result.format).toBe('pdf')
    expect(result.unitCount).toBe(1)
    expect(result.text).toContain('【第 1 页】')
    expect(result.text).toContain('disk full on web-01')
  })

  it('无文本层判为扫描件', async () => {
    await expect(parseDocument('scan.pdf', buildPdf(''))).rejects.toThrow('扫描件')
  })

  it('将带有图像的扫描页渲染为真实 JPEG', async () => {
    const bytes = buildPdf('scan')
    const result = await parseDocument('scan.pdf', bytes)
    expect(result.imageOnly).toBe(true)
    expect(result.visualPages).toEqual([1])
    const [image] = await renderPdfPages(bytes, [1])
    expect(image.subarray(0, 2).toString('hex')).toBe('ffd8')
  })

  it('伪 PDF 被拒绝', async () => {
    await expect(parseDocument('fake.pdf', Buffer.from('hello'))).rejects.toThrow('不是有效的 PDF')
  })
})

describe('parseDocument · DOCX', () => {
  it('提取中文正文', async () => {
    const result = await parseDocument('方案.docx', await buildDocx('订单服务启动失败'))
    expect(result.format).toBe('docx')
    expect(result.unitCount).toBeGreaterThanOrEqual(1)
    expect(result.text).toContain('订单服务启动失败')
  })

  it('非 zip 内容被拒绝', async () => {
    await expect(parseDocument('fake.docx', Buffer.from('hello'))).rejects.toThrow('不是有效的 .docx')
  })

  it('.doc 给出可执行的下一步', async () => {
    await expect(parseDocument('old.doc', Buffer.from('doc'))).rejects.toThrow('另存为 .docx')
  })
})
