# 039 技术方案

> 关联：[spec.md](./spec.md)

## 1. 依赖与加载方式

```jsonc
// dependencies
"unpdf": "2.2.3",     // ESM-only，动态 import
"mammoth": "1.13.0"   // CJS，静态 import
```

- `unpdf` 是 ESM-only，主进程构建为 CJS。用 `await import('unpdf')`：Rollup 的 `output.dynamicImportInCjs` 默认为 true，会在 CJS 输出里保留 `import()`，运行时由 Node 原生处理。已用宿主机脚本验证可解析。
- 两个库都只在导入文档时按需调用，不做顶层静态初始化，避免启动期加载 3MB 解析器。

## 2. 解析实现

`main/connectors/document-parse.ts`：

```ts
export async function parseDocument(
  name: string,
  bytes: Buffer
): Promise<{ text: string; unitCount: number; kind: 'pdf' | 'docx' }>
```

**PDF**（`unpdf`）

```ts
const { extractText } = await import('unpdf')
const result = await extractText(new Uint8Array(bytes), { mergePages: false })
// result.text: string[]，逐页
const text = result.text
  .map((page, index) => `【第 ${index + 1} 页】\n${page.trim()}`)
  .join('\n\n')
```

- 逐页提取保留页码；空页保留标题但正文为空。
- 全部页都为空 → 抛"未提取到文本，可能是扫描件"。

**DOCX**（`mammoth`）

```ts
import mammoth from 'mammoth'
const result = await mammoth.extractRawText({ buffer: bytes })
const text = result.value.replace(/\n{3,}/g, '\n\n').trim()
```

- `extractRawText` 只取纯文本，避免 HTML 标签污染上下文。
- 段落数按非空行统计。

**类型判定前置**：PDF 需 `%PDF-` 魔数；DOCX 需 `PK\x03\x04`。扩展名对不上直接拒绝，不交给解析器。

## 3. 落盘与读取

`attachment.store`：

- `saveAttachment` 增加可选 `extractedText?: string`，写入 `extracted.txt` 并在 meta 记 `textFileName` 与 `unitCount`。
- `readAttachmentText` 优先读 `textFileName`，不存在则读原始文件（038 的纯文本附件走这条）。
- 截断仍由 `truncateText` 统一处理（512KB / 8000 行），不在解析层重复。

## 4. 服务层

`attachment.service.importFiles`：

```
kind === 'document'
  → 魔数校验 → parseDocument（20 秒超时）→ 文本为空判失败
  → saveAttachment({ extractedText })
  → detail = `PDF ${pages} 页 · ${size} · 已提取`
```

超时用 `Promise.race`，超时后丢弃结果并标失败（解析器无法真正中断，只能放弃等待；风险已写入 spec）。

`buildAttachmentBlocks`：

- `kind === 'document'` 与 `text` 同等处理，头部标注 `【附件 N】方案.pdf（PDF 12 页，48KB；已提取 12 页）`。
- 图片仍只登记。

## 5. 目录影响

| 层 | 文件 | 改动 |
|---|---|---|
| Model | `connectors/document-parse.ts`（新） | PDF / DOCX 提取、魔数校验 |
| Model | `models/attachment.store.ts` | `extractedText`、`textFileName`、`unitCount`；读取优先级 |
| Service | `services/attachment.service.ts` | 接入解析、超时、detail 文案 |
| Service | `connectors/attachment-parse.ts` | `classifyAttachment` 不再拒收 document（改为接受 pdf/docx） |
| 测试 | `connectors/document-parse.test.ts`（新） | 最小 PDF / DOCX 夹具 |

## 6. 测试策略

- 用代码构造夹具，不引入二进制文件：
  - 最小 PDF：手写 xref 与单页文本流（038 探测脚本已验证可行）。
  - 最小 DOCX：`jszip` 组 `[Content_Types].xml` + `_rels/.rels` + `word/document.xml`。
- 断言：PDF 输出含 `【第 1 页】` 与正文；DOCX 中文正确；空 PDF 抛"扫描件"；伪 PDF（`%PDF-` 缺失）被拒。
- `jszip` 作为 devDependency 显式声明（虽然 mammoth 依赖它，但不依赖传递依赖做测试）。

## 7. 风险

| 风险 | 处理 |
|---|---|
| 主进程阻塞 | 5MB 上限 + 20 秒超时；worker 化留待后续 |
| `unpdf` 版本升级破坏 API | 锁定 `2.2.3`（规范要求新增依赖写理由并锁版本） |
| 解析器对畸形文件抛原始异常 | 统一 catch 后翻译成中文，不透传驱动栈 |
