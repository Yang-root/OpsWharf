# 040 技术方案

> 关联：[spec.md](./spec.md)

## 1. 能力采集

`engine.doStart` 的 `initialize` 结果里已有 `agentCapabilities.promptCapabilities.image`：

```ts
const init = await client.request('initialize', { … }, 15_000) as {
  agentCapabilities?: { promptCapabilities?: { image?: unknown } }
}
this.imageInput = init?.agentCapabilities?.promptCapabilities?.image === true
this.updateCurrent({ state: 'ready', error: null, model: DSH_MODEL, imageInput: this.imageInput })
```

`AiStatus` 增 `imageInput`，随 `status` 事件推给界面；界面不做二次推断。

## 2. 内容块装配（纯函数）

`main/ai/prompt-blocks.ts`：

```ts
export function buildPromptBlocks({ text, attachmentTexts, images, imageInput }) {
  const blocks: PromptContentBlock[] = [...attachmentTexts.map(t => ({ type: 'text', text: t }))]

  if (!imageInput && images.length > 0) {
    blocks.push({
      type: 'text',
      text: `【图片未发送】当前模型未声明图像输入能力，已跳过 ${images.length} 张图片。`
    })
  }
  if (imageInput) {
    for (const image of images) blocks.push({ type: 'image', mimeType: image.mimeType, data: image.data })
  }
  blocks.push({ type: 'text', text })
  return { blocks, skippedImages: imageInput ? 0 : images.length }
}
```

顺序固定为：附件文本 → 图片（可选）→ 用户问题。图片紧挨问题，模型更容易把图和诉求关联起来。

`toPromptImage(name, bytes)` 负责：扩展名→mime 白名单、≤5MB、魔数（复用 `attachment-parse.isImageContent`）、canonical base64。

## 3. 附件解析改造

`attachment.service`：

- `buildAttachmentBlocks` 不再为图片生成"仅登记"的文字块，改为返回 `{ textBlocks, images }`。
- 图片读 `original.*` 原始字节 → `toPromptImage`；失败抛出可读错误（"图片超过 5MB""不支持的图片格式"）。

## 4. 发送与自动退回

```ts
private dispatchPrompt(mode, sessionId, blocks, retry?: PromptContentBlock[]): void
```

- 首次发送用含图片的 blocks。
- 错误命中 `/image|modalit|does not declare|attachment/i` 且 `retry` 存在时：
  1. `this.imageInput = false`，推一次 status；
  2. 发 `notice`："图片未被接受（原因）；已按纯文本继续"；
  3. 用 `retry`（去掉图片、保留跳过说明）重发一次；
  4. 重发失败则按普通错误上报，不再重试。

不重试非图片类错误（鉴权、超时、配额），避免放大问题。

## 5. 界面

- `AiPanel` 订阅 `status.imageInput`，传给 `AttachmentBar`：图片卡片文案按能力切换。
- `notice` 事件进 store（`notice: string | null`），在输入框上方渲染一条黄色提示；下次发送或点击关闭时清空。
- 不写入消息历史，避免污染上下文。

## 6. 目录影响

| 层 | 文件 | 改动 |
|---|---|---|
| 契约 | `shared/api.ts` | `AiStatus.imageInput`、`AiEvent.notice` |
| Model | `ai/prompt-blocks.ts`（新） | 块装配与图片校验（纯函数） |
| Model | `services/attachment.service.ts` | 返回 textBlocks + images |
| Service | `ai/engine.ts` | 能力采集、块装配、自动去图重发、notice |
| View | `stores/ai.store.ts` | `notice` 字段与处理 |
| View | `components/ai/AiPanel.tsx`、`AttachmentBar.tsx` | 提示条与卡片文案 |
| 测试 | `ai/prompt-blocks.test.ts`（新） | 能力开关、顺序、校验 |

## 7. 测试策略

纯函数覆盖，不依赖真实模型：

- `buildPromptBlocks`：能力 true 时块序列为 `[text, image, text]`；false 时无 image 块且多一段跳过说明；`skippedImages` 计数正确。
- `toPromptImage`：1×1 PNG 通过且 base64 canonical；`.bmp` 拒绝；超 5MB 拒绝；伪装图片拒绝。
- 引擎重发逻辑抽成 `shouldRetryWithoutImages(message)` 纯函数，覆盖 image/非 image 两类错误。

真实端到端靠 `--probe-image-input`（已能返回 `ok:true`）与人工贴图验收。

## 8. 风险

| 风险 | 处理 |
|---|---|
| 重发造成两次计费 | 只重发一次、去掉图片；notice 说明 |
| 能力缓存过期（运行期换模型） | 首次失败即更新 `imageInput` 并推 status |
| 大图导致请求过大 | 5MB 上限；模型侧 32MB 硬限远高于此 |
