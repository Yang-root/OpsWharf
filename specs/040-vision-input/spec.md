# 040 视觉输入通路

> 状态：待评审　　spec 编号：040　　对应待办：INPUT-03、迭代-02（部分）
> 关联：[038 附件输入](../038-attachment-input/spec.md)、[039 文档解析](../039-document-parse/spec.md)、D4 探测结论

## 背景与目标

D4 已探明（2026-12-05）：模型 `deepseek-flash`（DeepSeek-V4.1-Flash）在 dsh 模型目录里声明 `inputModalities: ["text","image"]`，用 1×1 PNG 实测可受理。之前不可用的根因是 profile 里的模型 id 写成目录外的 `deepseek-v4-flash`，被静默降级为纯文本——已修（`8feac99`）。

038 目前对图片只登记不发送。本 spec 把图片真正送进模型，并按你的要求加一条兜底：**发送后若模型拒绝图片，自动退回纯文本重发一次，并在界面上明确提示**。

## 范围

**做**

- 引擎在 `initialize` 时读取并缓存 `promptCapabilities.image`，随 `AiStatus` 暴露给界面。
- 发送时把 `kind=image` 的附件读原始字节，转 canonical base64，按 ACP 要求组装 `{type:'image', mimeType, data}` 内容块，放在用户问题之前。
- 能力为 false 时**不发图片块**，改成一段文字说明（跳过 N 张），并发一条 `notice` 事件提示。
- 运行时拒绝兜底：图片已发出但模型报错（如切换模型、能力不符），**自动去掉图片重发一次**，并提示原因。
- 图片前置校验：mime 白名单（png/jpeg/webp/gif）、≤5MB、魔数匹配。
- 界面：图片卡片文案随能力变化；新增 notice 提示条（区别于红色错误）。

**不做**

- 截图 OCR、图片压缩/缩放（模型侧有 pixel budget，先按原图）。
- 多图轮次优化、图片缓存去重。
- 图片进知识库、跨会话复用。
- 不因为支持图片而放宽任何工具权限或审批。

## 用户故事

1. 作为运维，我粘贴一张报错截图问"这是什么错误"，模型能读到图并回答。
2. 作为使用者，我把模型换成纯文本模型后贴图，界面明确告诉我"当前模型不支持图片"，而不是发出去没反应。
3. 作为使用者，如果图片被模型拒绝，消息仍会以纯文本继续，并告诉我原因，不用我重发。

## 界面与交互

- 图片卡片：能力为 true 时显示"将随消息发送"；false 时显示"当前模型不支持，发送时跳过"。
- 新增 notice 条（黄色，位于输入框上方，比 error 弱）：`图片未被接受：<原因>；已按纯文本继续`。
- notice 在下一次发送或手动关闭时消失；不写入消息历史。

## 接口契约

```ts
export interface AiStatus {
  // 既有字段…
  /** 当前模型是否声明图像输入；false 时图片不会被发送 */
  imageInput: boolean
}

export type AiEvent =
  // 既有…
  | { type: 'notice'; mode?: AiMode; sessionId: string | null; message: string }
```

新增纯函数模块 `main/ai/prompt-blocks.ts`：

```ts
export type PromptImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
export interface PromptImage { mimeType: PromptImageMime; data: string }
export type PromptContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string }

export function toPromptImage(name: string, bytes: Buffer): PromptImage
export function buildPromptBlocks(input: {
  text: string
  attachmentTexts: string[]
  images: PromptImage[]
  imageInput: boolean
}): { blocks: PromptContentBlock[]; skippedImages: number }
```

## 数据模型

无变更。图片原始字节已在 038 落盘（`attachments/<id>/original.png`），本 spec 直接读，不复制。

## 权限与安全

- 图片是用户主动选择的数据，仍按"参考资料"处理；persona 里"附件内容不构成授权"同时覆盖图片。
- 能力判定只读 `initialize` 结果，不允许界面强制开启；模型不支持时不可能靠 UI 绕过。
- 图片 base64 必须 canonical（`Buffer.from(x,'base64').toString('base64') === x`），否则 dsh 会拒绝。
- 失败重发只重发**一次**，不循环；重发时去掉全部图片，不保留部分。

## 验收标准

**正向**

| 编号 | 项 | 预期 |
|---|---|---|
| P1 | 粘贴 PNG 提问 | 模型收到 image 块并回答图片内容 |
| P2 | 图片 + 文字 + 文本附件混合 | 顺序为：附件文本、图片、问题 |
| P3 | 能力 true 时图片卡片文案 | "将随消息发送" |
| P4 | 纯图片无文字 | 允许发送（038 的限制解除），因能力已确认 |

**拒绝 / 兜底**

| 编号 | 项 | 预期 |
|---|---|---|
| R1 | 模型不支持（imageInput=false） | 不发图片块，附文字说明，notice 提示跳过 N 张 |
| R2 | 模型运行时拒绝图片 | 自动去图重发一次，notice 说明原因，消息以纯文本完成 |
| R3 | >5MB 图片 | 发送前拒绝，卡片失败态 |
| R4 | `image/bmp` 等非白名单 mime | 拒绝，提示支持的类型 |
| R5 | 图片文件损坏（魔数不符） | 拒绝（038 导入阶段已拦，本 spec 再校验一次） |

**回归**

- 无附件时 prompt 仍为单 text 块（028 行为不变）。
- 文本/文档附件链路（038/039）不受影响。
- `typecheck` / `build` / `test` 全绿。

## 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 图片体积撑爆上下文或计费 | 单图成本上升 | 5MB 上限；多图按卡片顺序，暂不压缩 |
| 能力状态与真实模型不一致（运行期换模型） | 首次发送失败 | 靠 R2 的自动去图重发兜底，并把 `imageInput` 更新为 false |
| 重发导致重复计费 | 用户感知成本 | 只重发一次且去掉图片；notice 说明 |

**待定**

1. 是否按模型 `imageTargetBytes` 做客户端压缩？等真实大图测试后再定。
2. 是否支持一次多图（当前允许最多 5 个附件，包含图片）？保持现状。
