# 059 多模型提供商接入

> 状态：首期已实现，待验收　　spec 编号：059　　对应待办：INPUT-03（模型连接可配置）、UX-01 后续
> 关联：[006 AI 引擎](../006-ai-engine/spec.md)、[058 知识库检索](../058-knowledge-retrieval/spec.md)、[待开发清单 13.4](../../docs/运维Agent待开发功能清单.md)

## 1. 背景与目标

当前 AI 引擎只支持一个写死的模型：`profile.ts` 固定 `DSH_PROVIDER = deepseek-official`、`DSH_MODEL = deepseek-flash`，设置页只有一个 API Key 输入框，凭据固定存 `ai:deepseek`。用户无法接入中转站、公司网关或其他厂商模型，也无法切换视觉/非视觉模型。

DSH 已具备多提供商能力：`llm-pi-ai` 行在 base profile 中处于休眠态，只要在 `$DSH_HOME/profiles/ops/cordis.patch.yml` 写入 `providers` 配置，路由即注册并按 `apiKeyEnv` 逐请求解析密钥（见 dsh `docs/user/guide/providers.zh.md`）。因此本功能只需在应用侧做配置管理、patch 生成与界面，不修改 DSH 源码、不新增运行时。

目标：

1. **多提供商并存**：内置常用提供商（DeepSeek、OpenAI、Anthropic、Kimi、GLM）可分别保存密钥；新增「自定义模型 API」支持中转站、公司网关与 OpenAI/Anthropic/Gemini 兼容端点。
2. **默认模型可切换**：选择提供商 + 模型作为当前模型，切换后引擎重启并新建会话，不沿用旧会话的模型。
3. **密钥只写**：每个提供商的密钥独立加密存储，渲染层只拿脱敏预览；patch 里只出现环境变量名，不出现明文。
4. **能力如实声明**：模型可声明输入类型（文本/图片）；界面与状态展示当前模型的图片能力，最终以 ACP `initialize` 返回为准。
5. **不破坏现有链路**：仅配置 DeepSeek 时行为与现在一致（现有用户升级后无需重新填 Key）。

## 2. 范围

### 做

**配置模型**

- `AiModelSettings` 落在 `userData/ai-models.json`，原子写；字段见第 5 节。缺失或损坏时回退默认配置并保留备份文件。
- 默认配置：唯一提供商 `deepseek-official`（原生通道）、唯一模型 `deepseek-flash`、active 指向它。
- 内置预设（首期固定为以下五个，Provider ID 与 dsh 目录一致）：

  | 预设 | Provider ID | 认证方式 | 说明 |
  |---|---|---|---|
  | DeepSeek | `deepseek-official` | 原生 `llm-deepseek`，环境变量 `DEEPSEEK_API_KEY` | 保持现有通道与模型目录 |
  | OpenAI | `openai` | pi-ai，`apiKeyEnv` | 端点与协议由 dsh 目录提供 |
  | Anthropic | `anthropic` | pi-ai，`apiKeyEnv` | 同上 |
  | Kimi | `moonshotai`（另提供 `moonshotai-cn`） | pi-ai，`apiKeyEnv` | 国际站 / 国内站 |
  | GLM | `zai` | pi-ai，`apiKeyEnv` | 智谱 |

- 自定义提供商：Provider ID（小写字母/数字/连字符，1–32）、显示名、API 协议（`openai-completions` / `openai-responses` / `anthropic-messages` / `google-generative-ai`）、BaseURL（http/https，不得内嵌凭据）、至少一个模型。
- 每个提供商可配置多个模型：模型 ID、显示名（可选）、上下文窗口（可选）、最大输出（可选）、输入类型（`text` / `image`，至少一项，默认 `text`）。
- 模型名称与显示名不得包含空白与控制字符；同一提供商内模型 ID 唯一。
- 首期不提供「获取可用模型」探测，模型 ID 手动填写；失败时由引擎请求错误体现。

**密钥**

- 存储：复用现有 secrets 服务（safeStorage 加密落盘），键为 `ai:provider:<providerId>`；DeepSeek 原生沿有 `ai:deepseek`，迁移时若已存在则直接复用。
- 注入：启动子进程时把每个有密钥的提供商写到环境变量 `OPS_LLM_KEY_<PROVIDER_ID_UPPER_SNAKE>`（非字母数字转 `_`），patch 中 `apiKeyEnv` 引用同名变量；不写入 `cordis.patch.yml`、不写日志、不进审计参数。
- 渲染层只返回 `{ configured: boolean, preview: string }`，预览规则：保留首个 `-`/`_` 之前的标识与前 5、后 4 个字符，中间不足 8 个字符时整串显示为 `••••`。
- 清空密钥（提交空字符串）删除该提供商的存储覆盖；删除提供商时一并清除其密钥。

**Profile 与引擎**

- `ensureOpsProfile(subagentEnabled, modelSettings)` 在复制内置 patch 后追加生成段（`# BEGIN OPSWHARF MODELS` / `# END OPSWHARF MODELS`），内容包含：
  - `llm-pi-ai`：仅为需要 pi-ai 的提供商写 `providers`（`apiKeyEnv`、`api`、`baseURL`、`models`、`input`）；
  - `acp`：当前 active 的 `provider` / `model`，覆盖内置 patch 中的默认值。
- 生成段参与 profile 哈希：模型配置变化时重写 patch；重写前先剥离旧生成段，避免重复累积。
- 引擎启动读取 active 选择：`DSH_PROVIDER` / `DSH_MODEL` 由常量改为函数 `resolveActiveModel()`；`AiStatus.model` 继续返回模型 ID，新增 `provider` 字段。
- 会话：持久化会话增加模型指纹（provider + model）。模型或提供商变化时不再恢复旧会话，直接新建 Agent/Copilot 会话；未变化时沿用现有恢复逻辑。
- 切换 active 模型：若引擎处于 `ready` / `starting`，先停止引擎（保留密钥与配置），状态回到 `stopped`；下次发问自动按新配置启动。

**界面（设置 → AI 助手）**

- 状态卡：状态芯片、`提供商 / 模型`、`已配置 Key`、图片能力标记（`支持图片` / `仅文本`）、刷新状态。
- 「模型提供商」区块：
  - 内置卡片：DeepSeek 常驻；OpenAI / Anthropic / Kimi / GLM 可「添加」，已添加显示已保存、可编辑或移除。
  - 自定义卡片：新增后列出 Provider ID、BaseURL、协议、模型数量。
  - 每张卡片可编辑：显示名、API Key（只写，留空表示不修改）、模型列表增删改、默认模型选择。
  - 移除提供商：若被 active 引用则拒绝并提示先切换；移除需二次确认。
- 交互约束：保存/移除后即时刷新状态；错误就地展示（不弹全局异常）；密钥输入框粘贴/清除行为与现有 Key 输入一致。

### 不做

- 不接入 DSH 全量 40+ 提供商目录，只做上表五个预设 + 自定义。
- 不做「获取可用模型」探测、用量计费、路由回退/负载均衡、多模型同时对话。
- 不修改 DSH 源码或 `resources/dsh/profiles/ops/cordis.patch.yml` 的内置内容（仅在运行时追加生成段）。
- 不做每模型推理等级、兼容性开关（`compat`）、请求头/超时/重试的可视化编辑；需要时按 dsh 文档手工编辑 patch，本功能不覆盖。
- 不改变审批、scope、审计与写工具边界；模型切换不授予任何新工具。

## 3. 用户故事

1. 作为运维工程师，我在设置里填入公司网关的 BaseURL、协议与模型 ID，保存后选择该模型，直接开始问答，不需要改代码或手写 YAML。
2. 作为已有 DeepSeek 用户，升级后 Key 与模型保持不变，界面多出可选的提供商卡片，不需要重新配置。
3. 作为需要看截图的用户，我选择声明了图片能力的模型，状态卡显示「支持图片」，附件图片才会被发送；纯文本模型会明确提示不能读图。
4. 作为安全负责人，我确认密钥只加密存本机、界面只显示脱敏预览、patch 与审计中都没有明文。

## 4. 界面与交互

```text
设置 → AI 助手
┌──────────────────────────────────────────────────────┐
│ [就绪] [openai / gpt-4.1] [已配置 Key] [支持图片]  刷新 │
├──────────────────────────────────────────────────────┤
│ 模型提供商                                            │
│  ● DeepSeek（内置）       已配置 · 2 个模型   [编辑]  │
│  ● OpenAI（内置）         未添加              [添加]  │
│  ● Kimi / GLM / Anthropic ...                        │
│  + 自定义模型 API                                    │
├──────────────────────────────────────────────────────┤
│ 当前模型： [提供商 ▾]  [模型 ▾]              [应用]   │
└──────────────────────────────────────────────────────┘
```

- 「应用」切换当前模型后：提示「已切换，AI 引擎将重启并新建会话」，状态卡回到 `stopped`，下一次发问自动启动。
- 编辑弹层字段：显示名、API Key（只写、预览、清除）、模型列表（ID / 显示名 / 上下文 / 最大输出 / 输入类型）、默认模型。
- 自定义提供商额外字段：Provider ID（创建后不可改）、API 协议、BaseURL。
- 固定提示：密钥仅保存在本机并加密存储；模型能读取什么类型的内容由提供商标注与运行时声明共同决定。

## 5. 数据模型

```ts
export type AiModelApi =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'

export type AiModelInput = 'text' | 'image'

export interface AiModelConfig {
  id: string
  label?: string
  contextWindow?: number
  maxTokens?: number
  input: AiModelInput[] // 至少一项，默认 ['text']
}

export interface AiProviderConfig {
  providerId: string // 内置预设使用固定 ID；自定义不可与预设或保留名冲突
  label: string
  source: 'builtin' | 'custom'
  api?: AiModelApi // builtin 可省略（由 dsh 目录决定）；custom 必填
  baseURL?: string // builtin 可省略；custom 必填
  models: AiModelConfig[]
  updatedAt: string
}

export interface AiModelSettings {
  version: 1
  providers: AiProviderConfig[]
  active: { providerId: string; modelId: string } | null
}
```

- 文件：`userData/ai-models.json`；单文件上限 256 KB；提供商上限 20，单提供商模型上限 50。
- 损坏处理：JSON 解析失败或结构不合法时，重命名为 `ai-models.json.bak-<时间戳>`，使用默认配置并记录 warning。
- 保留名：`acp`、`llm`、`llm-pi-ai`、`deepseek-official` 之外的预设 ID 不可作自定义 ID；`deepseek-official` 只能由内置 DeepSeek 使用。

视图模型（IPC 返回）：

```ts
export interface AiProviderView extends Omit<AiProviderConfig, never> {
  key: { configured: boolean; preview: string }
  available: boolean // 是否已配置可启动（DeepSeek 需 key；pi-ai 需 key 与模型）
}

export interface AiModelSettingsView {
  providers: AiProviderView[]
  active: { providerId: string; modelId: string } | null
  presets: Array<{ providerId: string; label: string; added: boolean }>
  imageInput: boolean
  error: string | null
}
```

## 6. 接口契约

沿用现有 `ai:*` 通道约定（参数校验失败时抛出可读错误，由渲染层捕获提示）。

| 通道 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `ai:models` | — | `AiModelSettingsView` | 读取配置、预设与脱敏密钥状态 |
| `ai:models:saveProvider` | `AiProviderSaveInput` | `AiModelSettingsView` | 新增/更新提供商；校验 ID、协议、BaseURL、模型 |
| `ai:models:removeProvider` | `{ providerId: string }` | `AiModelSettingsView` | 被 active 引用时拒绝；同时清除密钥 |
| `ai:models:setKey` | `{ providerId: string; apiKey: string }` | `AiModelSettingsView` | 空字符串表示删除；长度上限 4096 |
| `ai:models:setActive` | `{ providerId: string; modelId: string }` | `AiStatus` | 校验存在性后切换并停止引擎（如运行中） |
| `ai:status` | — | `AiStatus` | 新增 `provider` 字段，其余不变 |

`AiProviderSaveInput`：

```ts
export interface AiProviderSaveInput {
  providerId: string
  label?: string
  api?: AiModelApi
  baseURL?: string
  models: AiModelConfig[]
  /** 仅新建自定义提供商时传；已有密钥可省略 */
  apiKey?: string
}
```

校验规则：

- `providerId`：`/^[a-z0-9][a-z0-9-]{0,31}$/`，不得为保留名；内置预设 ID 只允许编辑模型与密钥，不允许改协议/BaseURL。
- `api`：枚举值；`source=custom` 时必填。
- `baseURL`：`new URL()` 可解析、协议为 http/https、无用户名密码、长度 ≤ 512；自定义必填。
- `models`：1–50 个；`id` 1–120 字符，禁止空白与控制字符；`input` 非空且仅为 `text`/`image`；`contextWindow`/`maxTokens` 为正整数且 ≤ 10,000,000。
- `apiKey`：去除首尾空白后长度 0–4096，包含换行直接拒绝。
- `setActive`：`providerId` 与 `modelId` 必须存在于配置中，且该提供商已具备启动条件。

## 7. 权限与安全

- **密钥边界**：只有主进程读取明文；渲染层仅拿 `configured` 与 `preview`；不写入 `ai-models.json`、不写 URL query、不进审计参数与日志。
- **patch 内容**：生成段只含 `apiKeyEnv` 变量名、Provider ID、协议、BaseURL、模型 ID 与能力声明，不含密钥。
- **子进程环境**：仅引擎子进程获得 `OPS_LLM_KEY_*`；继承的环境继续按现有规则剔除 `OPSWHARF_` 等前缀。
- **Provider ID 注入**：ID 参与 YAML 生成与环境变量名，必须通过正则与保留名校验，禁止换行、`:`、引号等字符。
- **BaseURL**：禁止内嵌凭据；不自动追加路径；不校验连通性（首期），连通性失败由请求错误如实展示。
- **失败不回退**：active 指向的提供商缺 Key 时，启动报错并提示补 Key，不偷偷回退到 DeepSeek。
- **不扩大权限**：模型切换只改变模型，不改变 scope、工具集、审批与写白名单；Copilot 仍然无工具。
- **审计**：不新增工具；模型切换与提供商变更记录到主进程日志（不含密钥），并在界面状态中体现当前模型。

## 8. 验收标准

1. 仅配置 DeepSeek 时，升级后 Key 仍可使用，问答行为与现状一致，状态卡显示 `deepseek-official / deepseek-flash`。
2. 添加 OpenAI 兼容的自定义提供商（协议 `openai-completions`、BaseURL、模型 ID）并保存密钥后，「当前模型」可选择它；应用后引擎重启，状态显示该提供商与模型。
3. 已保存密钥在界面只显示脱敏预览；`ai-models.json`、`cordis.patch.yml`、日志与审计中均检索不到明文 Key。
4. 生成段在 `cordis.patch.yml` 中位置固定且只有一份；重复保存同一配置不产生重复段；切换模型后 `acp` 行的 provider/model 与选择一致。
5. 非法输入全部拒绝并就地提示：Provider ID 大写/含空格/保留名、BaseURL 非 http(s) 或内嵌凭据、空模型列表、重复模型 ID、`input` 为空、模型名含控制字符。
6. 移除被 active 引用的提供商被拒绝；先切换再移除成功，且其密钥被清除。
7. 声明 `input: [text, image]` 的模型在状态卡显示「支持图片」；运行时 `initialize` 未声明图片时以运行时为准并显示「仅文本」。
8. 切换提供商后旧会话不再恢复（新建会话）；切回原提供商且配置未变时按现有规则恢复。
9. `npm run typecheck`、`npm run build`、全量单测通过；新增校验、patch 生成、密钥脱敏、迁移与损坏回退均有单测。
10. 界面走查覆盖：状态卡、添加/编辑/移除提供商、密钥保存与清除、模型增删、切换模型、错误提示。

## 9. 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| dsh 内置目录的 Provider ID / 协议随版本变化 | 预设保存后启动失败 | 预设固定为已核对 ID；custom 显式写 `api`/`baseURL`/`models`，不依赖目录 |
| patch 行「替换整个 config」语义 | 生成段覆盖内置 `acp` 或误删字段 | 生成段只写 `llm-pi-ai` 与 `acp`，且由代码统一渲染并加单测 |
| 跨提供商切换后旧会话模型不一致 | 能力声明与实际不符 | 会话指纹加入 provider/model，变化即新建会话 |
| 图片能力声明与端点实际不符 | 请求被提供商拒绝 | 状态以运行时声明为准；界面标注「由提供商标注」；失败如实提示 |
| pi-ai 密钥环境变量命名冲突 | 密钥串用 | 统一 `OPS_LLM_KEY_*` 命名并做唯一性与保留名校验 |
| 首期无连通性测试 | 用户填错地址后才发现 | 请求错误原样展示；后续可加「测试连接」 |

待定（本期不做，需另行确认）：模型探测、每模型推理等级与 `compat` 可视化、多模型路由回退、OpenAI Responses/Gemini 的端到端真机验证样例。
