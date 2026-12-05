# 040 任务拆分

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 契约扩展 | `AiStatus.imageInput`、`AiEvent.notice`；typecheck 通过 | 完成 |
| T2 | 块装配纯函数 | `prompt-blocks.ts`：`toPromptImage` / `buildPromptBlocks` / `shouldRetryWithoutImages` | 完成 |
| T3 | 纯函数测试 | 能力开关、块顺序、跳过计数、mime 白名单、5MB 上限、重发判定 | 完成 |
| T4 | 附件服务改造 | `buildAttachmentBlocks` 返回 textBlocks + images；图片读原始字节转块 | 完成 |
| T5 | 引擎能力采集 | `initialize` 读 `promptCapabilities.image` 存入状态并推 status | 完成 |
| T6 | 发送与自动退回 | 含图发送；图片类错误自动去图重发一次 + notice + 更新能力 | 完成 |
| T7 | 界面 | 图片卡片文案按能力切换；notice 提示条 | 完成 |
| T8 | 回归与报告 | typecheck / build / test 全绿；写 `test-report.md`，真实贴图列人工验收 | 进行中 |

## 依赖顺序

T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8。

## 注意

- 重发只针对图片类错误，鉴权/超时/配额一律不重试。
- 重发时**全部**图片都去掉，不做"部分保留"。
- 能力为 false 时连图片块都不构造，避免服务端白跑一次准入。
- 图片块必须 canonical base64，dsh 会逐字节校验。
