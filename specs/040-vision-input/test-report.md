# 040 阶段测试报告

> 执行日期：2026-12-05　　方式：自动验证 + 协议级实测（探针）+ 2026-12-07 人工验收
> 结论：**自动验证、协议级与界面验收全部通过**

## 前置：D4 结论与修复

- 模型 `deepseek-flash`（DeepSeek-V4.1-Flash）在 dsh 模型目录中声明 `inputModalities: ["text","image"]`。
- 原 profile 用的 `deepseek-v4-flash` 不在目录内，被 `modelInfo()` 静默降级为纯文本（`inputModalities: ["text"]`）。
- 已修为 `deepseek-flash`（提交 `8feac99`），`--probe-image-input` 返回 `ok:true, imageCapability:true, sentImageBlock:true`。

## 环境

| 项 | 值 |
|---|---|
| 用例总数 | 503 通过 / 25 跳过（新增 9 例） |
| 探针 | `env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe . --probe-image-input` |

## 结果

| 编号 | 检查 | 结果 |
|---|---|---|
| A1 | `npm run typecheck` | 通过 |
| A2 | `npm run build` | 通过 |
| A3 | `npm test` | 503 passed / 25 skipped |
| A4 | 协议级发送（探针） | 通过：1×1 PNG 内容块被 dsh 准入并送达模型 |

### spec 验收项（自动可验部分）

| 编号 | 项 | 结果 |
|---|---|---|
| P2 | 块顺序：附件文本 → 图片 → 问题 | 通过（`buildPromptBlocks` 断言 `['text','image','text']`） |
| R1 | 能力 false 时不发图片块 | 通过（无 image 块，追加"已跳过 N 张"说明，`skippedImages` 计数正确） |
| R3 | >5MB 图片拒绝 | 通过（`toPromptImage` 抛"超过 5MB"） |
| R4 | 非白名单 mime | 通过（`.bmp` 抛"不支持的图片格式"） |
| R5 | 损坏图片 | 通过（魔数不符抛"已损坏"） |
| — | canonical base64 | 通过（往返一致断言） |
| R2 | 自动去图重发的判定 | 通过（`shouldRetryWithoutImages`：图片类错误 true；鉴权/配额/超时 false） |
| 回归 | 无附件时单 text 块 | 通过（与改造前一致） |

### 待人工验收

| 编号 | 项 | 说明 |
|---|---|---|
| P1 | 贴一张真实截图提问 | 需界面操作，确认模型回答了图片内容 |
| P3 | 图片卡片文案 | 能力 true → "将随消息发送"；能力 false → "跳过" |
| P4 | 纯图片无文字发送 | 需界面确认（038 的限制在本 spec 解除） |
| R2 | 真实触发自动退回 | 需把模型临时改回目录外 id（如 `deepseek-v4-flash`）后再贴图，观察"图片未被接受…已按纯文本继续" |

## 行为变更

1. `AiStatus` 增加 `imageInput`，界面据此显示图片能否发送；引擎在 `initialize` 时采集，运行期失败会降级为 false。
2. 图片不再"只登记不发送"：读原始字节转 canonical base64，作为独立 `image` 内容块放在问题之前。
3. 新增 `notice` 事件与黄色提示条（区别于红色错误），不写入消息历史。
4. 图片被模型拒绝时**自动去掉图片重发一次**，并提示原因；鉴权/配额/超时不重试。
5. 纯图片无文字在能力支持时允许发送。

## 未做与风险

- 图片不压缩、不改尺寸；5MB 上限，模型侧硬限 32MB。
- 一次最多 5 个附件（含图片），沿用 038 上限。
- 自动退回只重发一次，重发失败按普通错误上报。
- 能力缓存与真实模型可能不一致（运行期换模型）；已在首次失败时降级并提示。

## 补充（2026-12-06）：旧会话模型未对齐导致图像被跳过的修复

人工验收时发现：界面仍提示「当前模型未声明图像输入，已跳过 1 张图片」，而探针 `ok:true`。

- 根因：ACP 会话记住**创建时**的模型选择（`deepseek-v4-flash`，目录外纯文本）；`session/resume` 不应用 profile 的新模型，而 `initialize` 的图像能力按当前 profile（`deepseek-flash`）计算。两者不一致 → 会话内图片被拒。会话记录请求头 `"model":"deepseek-v4-flash"` 可证。
- 修复：`ai/session-model.ts` + `engine.resumeSession` —— resume 后从 `configOptions` 读 `id:'model'` 的 `currentValue`，与 `["deepseek-official","deepseek-flash"]` 不一致时调用 `session/set_config_option` 对齐；缺选项或失败则新建会话。
- 实测（临时用例 + dsh 真子进程 + DSH_HOME 副本）：旧会话 `before = ["deepseek-official","deepseek-v4-flash"]` → `after = ["deepseek-official","deepseek-flash"]`。
- 顺带修复 `cordis.subagent.patch.yml` 缺 `- id: acp` 模型覆盖与附件 persona 的漂移，`profile-patch.test.ts` 增加双 patch 回归断言。
- 验证：typecheck / build 通过；60 文件 513 passed / 25 skipped。P1/P3/P4 待重启应用后重新人工验收。

## 人工验收（2026-12-07，D2 测试环境）

| 项 | 结果 |
|---|---|
| P1 真实截图提问 | 通过：`vision-040.png` 640×360，模型答出 `OPSWHARF-VISION-040` 与白底/蓝框/红圆/黑字 |
| P3 图片卡片文案 | 通过：能力为 true 时显示“将随消息发送” |
| P4 纯图片无文字 | 通过（修复后）：原 `ai.store.send` 要求文本非空，已允许“无文本但有附件”；复测纯图片提问模型正常识别 |
| R2 自动去图重发 | 通过：发送魔数合法但内容损坏的 PNG，模型报 `Unsupported or malformed image data.`；界面提示“图片未被接受…已按纯文本继续”，随后重发完成并返回文本回答，`imageInput` 降级为 false |
| 能力不足提示 | 通过：历史消息中存在“当前模型未声明图像输入”提示 |

## 结论

自动验证、协议级实测与界面验收全部通过，无 P0/P1 缺陷。
