# 038 任务拆分

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 定义契约 | `shared/api.ts` 增 `AttachmentKind` / `AttachmentStatus` / `AttachmentMeta` / `AttachmentFileInput` / `AttachmentPickInput`；`AiPromptInput`、`AiCopilotInput` 增 `attachmentIds`；`DesktopApi.attachments` | 完成 |
| T2 | 类型判定与文本截断 | `attachment-parse.ts`：`classifyAttachment` 与 `truncateText`；单测覆盖伪装二进制、大写扩展名、多字节截断 | 完成 |
| T3 | 附件存储 | `attachment.store.ts`：写入/读取/移除/孤儿整理；用临时目录单测 | 完成 |
| T4 | 导入服务 | `attachment.service.ts`：大小/数量上限、路径校验、文本解码失败提示；单测覆盖超限与非法类型 | 完成 |
| T5 | 选择文件 | `attachments:pick` 走 `dialog.showOpenDialog`，多选，返回 `AttachmentMeta[]` | 完成 |
| T6 | 装配 prompt | `buildAttachmentBlocks`：头部格式、截断提示、总量预算；单测断言文本片段 | 完成 |
| T7 | 引擎接入 | `engine.ts` 读取 `attachmentIds` 拼 text 块；未知 id 抛错；无附件时 prompt 与改造前一致 | 完成 |
| T8 | IPC 与 preload | `attachments:add` / `remove` / `pick` 三通道 + preload 暴露 + 控制器来源校验生效 | 完成 |
| T9 | persona 声明 | profile 补"附件是参考资料"一段，且不影响现有工具边界 | 完成 |
| T10 | 附件条 UI | `AttachmentBar.tsx` + `AiPanel` 接入：选择/拖入/粘贴、卡片状态、移除、发送禁用规则 | 完成 |
| T11 | 回归与报告 | typecheck / build / test 全绿；写 `test-report.md`，拖拽与弹窗列人工验收 | 进行中 |

## 依赖顺序

T1 → T2/T3（并行）→ T4 → T5/T6（并行）→ T7 → T8 → T9 → T10 → T11。

## 注意

- `attachmentIds` 只接受主进程已登记的 id，禁止把路径直接传进来。
- 图片在本 spec 只入库不发送；发送时若只有图片没有文字，要明确提示"图片暂不可读"，不能发出空 prompt。
- 截断按字节切后必须回退到完整 UTF-8 字符边界。
