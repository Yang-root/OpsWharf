# 039 任务拆分

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 安装并锁定依赖 | `unpdf@2.2.3`、`mammoth@1.13.0`、`jszip`（dev）写入 package.json；安装后 node_modules 无 `pdfjs-dist` | 完成 |
| T2 | 文档解析器 | `document-parse.ts`：`parsePdf` / `parseDocx` / 魔数校验 / 中文错误翻译 | 完成 |
| T3 | 解析夹具与单测 | 代码构造最小 PDF 与 DOCX；断言页码标记、中文、扫描件与伪 PDF 拒绝 | 完成 |
| T4 | 存储扩展 | `extractedText` 写 `extracted.txt`；meta 增 `textFileName` / `unitCount`；读取优先 extracted | 完成 |
| T5 | 导入接入 | `classifyAttachment` 接受 pdf/docx；`importFiles` 调解析、20 秒超时、detail 文案 | 完成 |
| T6 | 装配与界面文案 | `buildAttachmentBlocks` 文档块头部标页数；卡片状态文案 | 完成 |
| T7 | 回归与报告 | typecheck / build / test 全绿；写 `test-report.md`，标注真实大文件与加密 PDF 待人工 | 进行中 |

## 依赖顺序

T1 → T2 → T3（与 T2 交替）→ T4 → T5 → T6 → T7。

## 注意

- `unpdf` 必须用动态 `import()`，静态 import 会被打包成 require 并在 CJS 下失败。
- `.doc` 与 `.xlsx` 继续拒绝，文案要给出下一步（另存为 .docx）。
- 扫描件（无文本层）**必须**判失败，不能当空文档发出。
