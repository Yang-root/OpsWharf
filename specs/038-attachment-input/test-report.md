# 038 阶段测试报告

> 执行日期：2026-12-05　　方式：自动验证 + 短时启动
> 结论：**自动验证通过；拖拽/粘贴/选择器与截图交互待人工验收**

## 环境

| 项 | 值 |
|---|---|
| 应用版本 | ops-agent-desktop 0.1.0 |
| 用例总数 | 486 通过 / 25 跳过 |
| 新增用例 | 12（`attachment-parse.test.ts`） |
| 启动 | `env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe .`，18 秒无报错 |

## 结果

| 编号 | 检查 | 结果 |
|---|---|---|
| A1 | `npm run typecheck` | 通过 |
| A2 | `npm run build` | 通过 |
| A3 | `npm test` | 486 passed / 25 skipped |
| A4 | 启动 18 秒 | 无导入错误、无附件整理报错 |

### spec 验收项（自动可验部分）

| 编号 | 项 | 结果 |
|---|---|---|
| P1 | 文本附件内容进入 prompt | 逻辑就绪（`buildAttachmentBlocks` 生成 `【附件 1】…<<<…>>>` 块）；端到端需真实模型回话验证 |
| P2 | 超限截断提示 | 通过（`truncateText` 用例：512KB / 8000 行、提示文案含"已截断"） |
| P3 | 图片仅登记不发送 | 通过（非文本附件生成"当前模型未启用图片读取"说明块；仅图片+无文字时抛错） |
| P4 | 移除后不再发送 | 通过（移除同时清理本地卡片与磁盘目录；未知 id 发送前抛错） |
| R1 | 单文件 >5MB 拒绝 | 通过（渲染层先行拦截 + 主进程二次校验） |
| R2 | >5 个附件拒绝 | 通过（主进程 `MAX_FILES_PER_PROMPT`） |
| R3 | 二进制伪装 .log 拒绝 | 通过（NUL 字节检测与 UTF-8 替换率判定） |
| R6 | `.exe` / `.dll` 拒绝 | 通过（扩展名白名单） |
| 多字节截断 | 不切半字符 | 通过（`safeUtf8End` 回退到完整字符，用例断言无 U+FFFD） |

### 待人工验收

| 项 | 说明 |
|---|---|
| 拖入文件 | 需在界面上拖一次，确认卡片状态与失败提示 |
| 粘贴截图 | 需确认 `paste` 事件能取到 `clipboardData.files` |
| 系统选择器 | 需确认多选、过滤、取消三个分支 |
| 附件卡片移除与发送清空 | 需点验 |
| 真实模型引用 | 需一次带附件提问，确认回答引用了文件名与覆盖范围 |

## 行为变更

1. AI 面板新增附件条：选择、拖入、粘贴；卡片显示名称、大小、状态、移除。
2. `AiPromptInput` / `AiCopilotInput` 新增 `attachmentIds`；未知 id 直接报错，不静默忽略。
3. prompt 结构由"单个 text 块"变为"附件 text 块 + 用户问题"，无附件时与改造前一致。
4. 附件存储于 `userData/attachments/<uuid>/`（原始文件 + meta.json）；启动时把缺 meta 的目录移入 `_orphan/`，不删除。
5. persona 增加两条约束：附件是参考资料、必须说明读取范围与截断。

## 未做与风险

- 图片在本 spec 只登记不发送，视觉通路见 040（依赖 D4）。
- PDF / DOCX 在 039；当前选择器里选了会被拒收并提示"暂不支持"。
- 历史记录只保存附件名，不保存正文；重新选择附件留给后续。
- `attachment-store` 与 `attachment.service` 依赖 Electron `app.getPath`，未写单元测试，靠启动验证与后续手工验收覆盖。

## 补充（2026-12-06）：入口收进输入框，拖拽/粘贴覆盖整个输入区

人工反馈「添加附件」独立成条不在输入框内，且拖拽/粘贴只在附件条上生效（文本域上无效）。

- `AttachmentBar.tsx` 重写为 `AttachmentDraft.tsx`：导出 `useAttachmentDraft` 钩子（文件选择、导入、移除、错误、拖拽态 + `zoneProps`/`hiddenInput`/`chips`）。
- `AiPanel`：回形针图标按钮进入输入框底部工具栏（角色选择左侧）；附件胶囊显示在文本域上方；`zoneProps` 挂在整个输入框容器——拖入任意位置高亮并提示「松开以添加附件」，textarea 内 Ctrl+V 粘贴图片/文件同样被接管（仅剪贴板含文件时拦截，纯文本粘贴不受影响）。
- 拖拽用 dragenter/leave 深度计数防止子元素间闪烁；dragover/drop 始终 preventDefault，避免 Electron 把文件当导航打开。
- 验证（隔离 userData 实例 + Computer Use 实测）：回形针在框内、点击可打开系统选择器；剪贴板放入真实 PNG（245KB）后在输入框粘贴，胶囊「shot1.png 245.3KB」出现在框内；Agent/Copilot 两种模式布局正常。typecheck / build 通过；60 文件 513 passed / 25 skipped。
- 未实测：真实 OS 拖拽（SDK 无法模拟文件拖拽），仅走查代码路径；其与粘贴共用 `addFiles`。

## 补充（2026-12-06）：点附件胶囊打开原文件 / 预览图片

人工反馈「图片上传后在输入框上方再次点击打不开」。原胶囊是纯展示元素，没有点击行为。

- 新增 `attachments:open`（系统默认程序打开原文件）与 `attachments:readImage`（图片读出为 data URL）两个 IPC；`originalFilePath` 从 `attachment.store` 导出复用。
- 胶囊改为按钮：图片走界内预览浮层（大图居中 + 下方「× 文件名」胶囊，点击胶囊或遮罩 / Esc 关闭），其他附件用系统默认程序打开；失败卡片不可点。
- 图片不走系统默认程序的原因：本机 `.png` 关联指向百度网盘看图（`BaiduNetdiskImageViewerAssociations`），`shell.openPath` / `Invoke-Item` 均无可见窗口——系统关联损坏时界内预览是唯一可靠路径。
- 验证（隔离 userData 实例 + Computer Use）：粘贴 PNG 后点胶囊出现预览浮层（大图 + 文件名胶囊样式，与用户参考图一致），点击胶囊 / Esc 关闭、× 移除正常；typecheck / build 通过；60 文件 513 passed / 25 skipped。

## 补充（2026-12-06）：上下文用量改为圆环指示

输入框右下角的「上下文 0%」文字胶囊改为圆环 + 百分比：`AiPanel.tsx` 新增 `ContextRing` 组件（SVG 双圆，底环 20% 透明，进度弧随用量填充，0% 不画弧避免圆头笔帽画出圆点）。无用量数据时只显示空环、不显示占位符；悬停圆环提示「上下文使用 X%（已用 a / b tokens）」。验证：隔离实例空环无多余字符；typecheck / build 通过。

## 结论

自动验证通过，无 P0/P1 缺陷。四项交互行为待人工点验。
