# 059 阶段测试报告

## 环境

- 系统：Windows 10（Asia/Shanghai），日期 2026-12-14
- Node.js：v24.21.0；应用：ops-agent-desktop 0.1.0；dsh 0.2.3-alpha.2
- 构建：`npm run typecheck`、`npm run build` 通过（tsc --noEmit + electron-vite build）
- 单测：Vitest，新增 2 个测试文件（`model-settings.test.ts`、`ai-model-settings.store.test.ts`），扩充 `profile.test.ts` 与 `session-model.test.ts`，合计 33 项相关用例
- 全量回归：`npm test` 共 1114 项，1049 通过、64 跳过（集成用例按环境跳过）、1 失败
  - `src/main/services/infra.s3.test.ts`「文件名冲突不覆盖」：Windows 下目录路径返回 `EISDIR`，断言期望 `EEXIST`；属 060 存量代码，与本次改动无关
  - 同批次的 `release.repository.test.ts`「超限裁剪最旧」在并行满载时偶发 5s 超时，单独运行与复跑均通过，属既有用例的时序问题

## 结果

### 配置与校验（`model-settings.test.ts`，22 项）

| 编号 | 用例 | 结果 | 备注 |
|---|---|---|---|
| M-01 | 默认配置只含内置 DeepSeek，active 指向 deepseek-flash | 通过 | 升级用户无需重新填 Key |
| M-02 | active 指向不存在提供商/模型时回退首个提供商的第一个模型 | 通过 | 不产生悬空选择 |
| M-03 | 密钥存储键与环境变量名映射 | 通过 | `ai:deepseek` 复用；`OPS_LLM_KEY_MY_GATEWAY` |
| M-04 | Provider ID 接受小写字母/数字/连字符 | 通过 | 1–32 字符 |
| M-05 | 拒绝大写、空格、超长、保留名与预设 ID | 通过 | `acp`/`openai` 等均拒绝 |
| M-06 | 内置 ID 必须是预设 ID | 通过 | 未知内置 ID 报错 |
| M-07 | 模型列表为空、重复 ID、含空白/控制字符被拒绝 | 通过 | — |
| M-08 | 模型 input 为空或含非法值被拒绝 | 通过 | 仅 text/image |
| M-09 | 上下文与最大输出必须为正整数且 ≤ 10,000,000 | 通过 | 0 与 10,000,001 均拒绝 |
| M-10 | 输入类型去重并保留容量字段 | 通过 | `[text,image,text]` → `[text,image]` |
| M-11 | 自定义提供商必填协议与 BaseURL | 通过 | 缺一即报错 |
| M-12 | 拒绝非 http(s) 与内嵌凭据的 BaseURL | 通过 | `ftp://`、`user:pass@` 均拒绝 |
| M-13 | 内置预设忽略界面传来的协议与地址 | 通过 | 由 dsh 目录决定 |
| M-14 | API Key 去空白、拒绝换行与超长 | 通过 | 上限 4096 |
| M-15 | 脱敏预览保留标识与前 5 后 4 字符 | 通过 | `sk…sk-12••••cdef` |
| M-16 | 过短密钥整串打点 | 通过 | `••••` |
| M-17 | 仅 DeepSeek 时不生成 llm-pi-ai 段 | 通过 | 只写 acp |
| M-18 | 自定义提供商写出协议/地址/模型，纯文本省略 input | 通过 | 生成段检索不到 `sk-` |
| M-19 | active 指向自定义模型时 acp 行同步 | 通过 | — |
| M-20 | 合法配置解析成功 | 通过 | — |
| M-21 | 版本、结构、模型字段与自定义缺失均解析失败 | 通过 | 交由仓储备份回退；伪造内置 ID 与占用预设 ID 的自定义同样拒绝 |
| M-22 | 图片能力声明跟随 active 模型的 input | 通过 | 默认 DeepSeek 声明图片 |

### 配置仓储与密钥（`ai-model-settings.store.test.ts`，6 项）

| 编号 | 用例 | 结果 | 备注 |
|---|---|---|---|
| S-01 | 首次读取生成默认配置并写入 `ai-models.json` | 通过 | 原子写 |
| S-02 | 写入后可原样读回 | 通过 | — |
| S-03 | JSON 损坏时备份为 `ai-models.json.bak-<时间戳>` 并回退默认 | 通过 | 记录 warning |
| S-04 | 结构不合法时同样备份并回退 | 通过 | — |
| S-05 | 密钥按提供商独立存取，空串删除 | 通过 | 复用 safeStorage |
| S-06 | 只把已配置密钥的提供商交给子进程 | 通过 | 未配置不注入 |

### patch 生成与幂等（`profile.test.ts`，9 项）

| 编号 | 用例 | 结果 | 备注 |
|---|---|---|---|
| P-01 | profile 同步与哈希标记 | 通过 | 原有行为不变 |
| P-02 | 默认 patch 禁用子代理 | 通过 | — |
| P-03 | 开启子代理实验后切换 patch 并限制并发/深度 | 通过 | — |
| P-04 | 关闭实验恢复标准 patch | 通过 | — |
| P-05 | 启动参数注入 DSH_HOME 与按提供商 Key | 通过 | `DEEPSEEK_API_KEY` + `OPS_LLM_KEY_*` |
| P-06 | 未配置密钥的提供商不注入环境变量 | 通过 | — |
| P-07 | 默认配置只写 acp 行 | 通过 | 不生成空 providers |
| P-08 | 自定义提供商写入 llm-pi-ai 段且只含变量名 | 通过 | 内置 DeepSeek 不重复注册 |
| P-09 | 重复保存与切换子代理后仍只有一份生成段 | 通过 | 标记计数 = 1 |

### 会话模型指纹（`session-model.test.ts`，7 项）

| 编号 | 用例 | 结果 | 备注 |
|---|---|---|---|
| C-01 | 模型值按 `[provider, model]` 编码 | 通过 | dsh model-control 约定 |
| C-02 | 从 configOptions 提取当前模型并给出目标值 | 通过 | — |
| C-03 | 自定义提供商作为目标时按新模型对齐 | 通过 | — |
| C-04 | 模型一致时 current 等于 desired | 通过 | — |
| C-05 | 缺少 configOptions / 模型选项 / currentValue 非字符串返回 null | 通过 | 调用方新建会话 |

### 真实 dsh 装配校验（临时 DSH_HOME + `--dump-config`）

| 编号 | 用例 | 结果 | 证据 |
|---|---|---|---|
| D-01 | 默认（仅 DeepSeek）配置：dump 后 `acp` 为 `deepseek-official / deepseek-flash`，`llm-pi-ai` 无 config | 通过 | dsh 0.2.3-alpha.2 `--dump-config` |
| D-02 | 含自定义提供商的配置：dump 后 `llm-pi-ai.config.providers.my-gateway` 含 `displayName`/`apiKeyEnv`/`api`/`baseURL`/`models`，`vision-preview` 的 `input` 为 `[text, image]` | 通过 | 同上 |
| D-03 | 生成段 `acp` 覆盖内置 `acp` 行（同名 id 按顺序生效），无重复启动告警 | 通过 | 同一文件内两条 `- id: acp`，dump 取后者 |
| D-04 | 特殊字符（显示名含引号与冒号、模型 ID 含 `: #`）经 JSON 转义后仍被 YAML 正确解析 | 通过 | `yaml` 包解析 + dump 一致 |

### 未执行（需环境或人工）

| 编号 | 用例 | 状态 | 原因 |
|---|---|---|---|
| R-01 | DeepSeek 现有链路回归（配置 Key → 启动 → 对话） | 未执行 | 需要真实 DeepSeek Key 与桌面实例 |
| R-02 | 自定义 OpenAI 兼容端点端到端（保存 → 切换 → 启动 → 一次请求） | 未能执行 | 无可用第三方网关；启动前缺 Key 校验与错误提示由单测覆盖 |
| R-03 | 界面走查（状态卡、添加/编辑/移除、密钥保存与清除、模型增删、切换、错误就地提示） | 未能执行 | 本轮未启动桌面实例；代码路径与类型检查覆盖，需人工补验 |

## 结论

- 配置校验、patch 生成幂等、密钥存取与脱敏、会话模型指纹均有单测覆盖，typecheck 与 build 通过。
- 生成段经真实 dsh 0.2.3-alpha.2 `--dump-config` 验证：默认与自定义两种配置均能装配，`acp` 覆盖生效，特殊字符转义正确，patch 中不含密钥。
- 全量回归仅有 1 项与本次改动无关的存量失败（见环境说明）。
- 真实第三方端点与界面走查未执行，验收标准第 2、3、7、10 条需在具备网关与桌面环境时补验。
