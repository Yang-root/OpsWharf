# 059 任务拆分（tasks）

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 模型配置类型与校验（`model-settings.ts`） | 类型、默认配置、预设表、Provider/模型/BaseURL/密钥校验与保留名规则齐备；单测覆盖合法与非法输入 | 已完成 |
| T2 | 配置仓储（`ai-model-settings.store.ts`） | `ai-models.json` 原子写；首次生成默认配置；损坏时备份并回退；单测覆盖读写与损坏场景 | 已完成 |
| T3 | patch 生成与幂等写入（`renderModelPatch` + `ensureOpsProfile`） | 生成段含 `llm-pi-ai`（仅 pi-ai 提供商）与 `acp`；重复保存不产生重复段；纯 DeepSeek 配置不产生 `llm-pi-ai` 段；单测覆盖 | 已完成 |
| T4 | 密钥存取与环境注入 | 按提供商加密存取；环境变量名映射与保留名校验；DeepSeek 复用 `ai:deepseek`；单测覆盖脱敏预览与清除 | 已完成 |
| T5 | 引擎动态模型（`engine.ts` / `profile.ts` / `probe-image.ts`） | 启动使用 active 选择；缺 Key 明确报错不回退；`AiStatus` 返回 provider/model；巡检分析与图片探测跟随当前模型 | 已完成 |
| T6 | 会话模型指纹（`session-model.ts` / 会话持久化） | 模型变化不恢复旧会话；未变化正常恢复；对齐逻辑参数化；单测覆盖 | 已完成 |
| T7 | IPC 与契约（controller / preload / `api.ts`） | 五个 `ai:models*` 通道按 spec 返回视图；`ai:setApiKey` 兼容映射；入参越界拒绝且错误可读 | 已完成 |
| T8 | 设置界面（状态卡 + 提供商区块 + 当前模型选择） | 内置与自定义提供商可添加/编辑/移除；密钥只写与预览；模型增删改；切换模型提示并停止引擎；错误就地展示 | 已完成（走查待补验） |
| T9 | 回归与验证 | DeepSeek 单 Key 流程不退化；`npm run typecheck`、`npm run build`、全量单测通过；界面走查记录归档到 test-report | 部分完成：typecheck/build/全量通过，DeepSeek 回归与界面走查待补验 |
| T10 | 文档同步 | 开发计划新增 P17 行；待开发清单 INPUT-03 状态更新；test-report 归档 | 已完成 |
