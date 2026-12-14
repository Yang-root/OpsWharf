# 059 技术方案（plan）

## 1. 总体思路

不修改 DSH 源码与内置 profile 内容，在应用侧做三件事：

1. **配置与凭据**：新增模型设置仓储（`ai-models.json`）与按提供商的密钥读写（复用 `secret.store`）。
2. **运行时装配**：引擎启动时把模型配置渲染成 patch 生成段追加到 `$DSH_HOME/profiles/ops/cordis.patch.yml`，并把密钥以 `OPS_LLM_KEY_*` 注入子进程环境。
3. **界面与契约**：设置页新增提供商管理与当前模型选择，通过新 IPC 通道读写；`AiStatus` 增加 `provider`。

## 2. 目录影响

| 文件 | 变更 |
|---|---|
| `src/main/ai/model-settings.ts`（新增） | 类型、默认配置、校验、预设表、`renderModelPatch()`、密钥环境变量名映射、脱敏预览 |
| `src/main/models/ai-model-settings.store.ts`（新增） | `ai-models.json` 原子读写、损坏备份与默认回退 |
| `src/main/services/ai-model-settings.service.ts`（新增） | 用例编排：读取视图、保存/移除提供商、设置密钥、切换 active；controller 只做入参转发 |
| `src/main/ai/profile.ts` | `ensureOpsProfile(subagentEnabled, settings)`：追加/剥离生成段，哈希纳入生成段；`buildLaunchConfig(apiKey, settings)` 注入 `OPS_LLM_KEY_*`；`resolveActiveModel()` |
| `src/main/ai/engine.ts` | 启动读取 active；`AiStatus.model`/`provider` 动态；会话指纹加入模型；`setActive` 时停止引擎 |
| `src/main/ai/session-model.ts` | `planModelAlignment(configOptions, desired)` 参数化，去掉常量依赖 |
| `src/main/ai/probe-image.ts` | 使用 active 模型而非 `DSH_MODEL` |
| `src/main/controllers/ai.controller.ts` | 新增 `ai:models*` 通道 |
| `src/preload/index.ts` / `src/shared/api.ts` | 类型与 `window.api.ai.models*` 方法 |
| `src/renderer/src/components/settings/SettingsView.tsx` | 替换单一 Key 区块为状态卡 + 提供商区块 + 当前模型选择 |
| `src/renderer/src/components/settings/*`（新增 1–2 个组件） | 提供商卡片、编辑弹层；复用现有 `field`/`btn`/`chip` 样式 |
| `src/renderer/src/stores/ai.store.ts` | 增加模型设置读取/保存动作，切换后刷新状态 |

## 3. 关键实现细节

### 3.1 patch 生成段

```yaml
# BEGIN OPSWHARF MODELS
- id: llm-pi-ai
  config:
    providers:
      openai:
        apiKeyEnv: OPS_LLM_KEY_OPENAI
        models:
          - id: gpt-4.1
            input: [text, image]
      my-gateway:
        apiKeyEnv: OPS_LLM_KEY_MY_GATEWAY
        api: openai-completions
        baseURL: https://gateway.example/v1
        models:
          - id: legacy-chat
# END OPSWHARF MODELS
- id: acp
  config:
    provider: openai
    model: gpt-4.1
# END OPSWHARF ACP
```

- 生成前用标记行剥离旧段，再追加新段，保证幂等。
- 内置 DeepSeek 走原生 `llm-deepseek` 通道，不写入 `llm-pi-ai`；active 指向它时只写 `acp` 覆盖。
- 内置 pi-ai 预设不写 `api`/`baseURL`，交给 dsh 目录；custom 全部显式写入。
- `input` 只在声明 `image` 时写出完整列表，纯文本可省略（默认 `[text]`），避免覆盖目录能力。

### 3.2 密钥注入

- 环境变量名：`OPS_LLM_KEY_` + `providerId.toUpperCase().replace(/[^A-Z0-9]/g, '_')`。
- `buildLaunchConfig` 遍历有密钥的提供商写入 env；内置 DeepSeek 继续写 `DEEPSEEK_API_KEY`。
- 启动前校验 active 提供商是否具备 key（DeepSeek 或 pi-ai），缺失时报「请先为 <显示名> 配置 API Key」。

### 3.3 会话与模型对齐

- `ai-sessions.json` 增加 `modelKey: "<provider>/<model>"`；恢复条件增加 `saved.modelKey === currentModelKey`。
- `planModelAlignment` 改为接收期望 provider/model，供 `session/resume` 后的 `set_config_option` 使用（保留现有行为作为第二道对齐）。
- `ai:models:setActive`：写配置 → 若引擎非 `stopped` 则调用 `engine.stop()` → 返回 `ai:status`。

### 3.4 迁移与兼容

- 首次读取无 `ai-models.json` 时生成默认配置；`ai:deepseek` 已存在则标记 DeepSeek 已配置，无需重新输入。
- `AiStatus` 新增 `provider: string | null`，旧渲染层字段保持；`configured` 语义改为「active 提供商已配置密钥」。
- 现有 `ai:setApiKey` 保留，内部映射到 DeepSeek 提供商的 `setKey`，避免旧界面/测试回归。

## 4. 测试策略

- 单测（Vitest）：
  - 校验：ID/保留名/BaseURL/协议/模型/input/上下文上限/密钥长度与换行。
  - 生成：patch 幂等、内置 vs 自定义字段、active 覆盖、无 pi-ai 提供商时不生成空 providers。
  - 迁移：无配置文件默认值、损坏文件备份回退。
  - 脱敏：预览规则、空密钥、短密钥。
  - 会话指纹：模型变化触发新建，未变化恢复。
- 集成/真机：
  - DeepSeek 现有链路回归（配置 Key → 启动 → 对话）。
  - 自定义 OpenAI 兼容端点（可用本地 mock 服务或用户网关）验证：保存 → 切换 → 引擎启动 → 一次请求；无可用网关时至少验证启动前校验与错误提示。
- 界面走查：添加/编辑/移除、密钥保存与清除、模型增删、切换、错误就地提示。

## 5. 风险与取舍

| 取舍 | 说明 |
|---|---|
| 保留 DeepSeek 原生通道而非统一到 pi-ai | 降低升级风险，视觉能力与目录行为与现状一致；后续可再统一 |
| 首期不做模型探测 | 减少网络与协议分支；模型 ID 手填，错误由请求暴露 |
| 切换模型即重启引擎 | DSH 会话记住创建时模型，跨提供商更稳；代价是切换时中断当前会话 |
| 生成段剥离再追加 | 避免 patch 重复膨胀；需要在写入前严格匹配标记行 |
