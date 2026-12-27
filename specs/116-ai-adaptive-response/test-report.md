# 116 自适应输出与受控执行验收记录

2026-12-21 · Windows · Electron 桌面版

**本地自动化通过，暂未通过发布验收。** 已接入聊天和任务执行链路。模型对照仍有虚构指标、知识错误和复述规则的样本。不能据此认定 45/50 的自然度目标或全部专项联调通过。

## 本地回归

| 检查 | 结果 |
| --- | --- |
| 修改前基线 | 198 个文件，1749 个测试通过 |
| 类型检查与最终隔离构建 | npm.cmd run typecheck、electron-vite build 通过 |
| 单元测试 | 200 个文件，1831 个测试通过，排除 *.integration.test.ts |
| 桌面和模块冒烟 | 26 个脚本退出码均为 0。共用表格解析和任务剩余时间调整后，再次构建并复测 agent-task-progress 通过 |
| 工作区 | 仅在隔离配置和模拟目标下演练，未调用用户真实模型密钥、远端 SSH、数据库写入、生产部署或外部通知 |

参加回归的脚本位于 apps/desktop/scripts，文件名为 smoke-名称.cjs。

- 模块与部署覆盖 deployment-governance、module-bridge-observability、module-bridge-automation、k8s-graph、project-release、k8s-plan、super-ssh-agent、learning-loop、load-balancing、inspection-node、deploy-docker。
- 桌面覆盖 navigation、agent-task-progress、workflow、inspection-plan、alert-trace、fault-analysis、feishu、deployment-preview、sftp-graphical、host-group、icons、incident-analysis-evidence、incident-analysis、incidents、recovery-guard。

回归期间曾发现草稿被误判为只读查询、进度卡隐藏工具摘要。修正后保留草稿分类和折叠的工具摘要，相关脚本已重跑。

## 模型对照

使用 [50 组输入](../../apps/desktop/scripts/adaptive-samples.json) 和 [对照脚本](../../apps/desktop/scripts/eval-adaptive-response.cjs)。[原始 JSONL](model-results.jsonl) 按组记录提问、前后输出、停止原因、输出 token 及耗时。里面包含故意保留的错误回答，不应用作操作手册。

本机 Ollama 使用 qwen2.5:0.5b，清单摘要 6467b5fd1dd4，温度 0，种子 116，上下文 4096，最多生成 180 token。使用无授权目标和合成工作区，追问提供上一轮用户问题。直接比较新旧提示构造函数的单次模型输出，未接入工具、桌面后处理和自动修订，不是完整多轮 ACP 测试。此模型仅用于隔离评测，未更改应用默认模型。可在 apps/desktop 下用 Node 运行 scripts/eval-adaptive-response.cjs，参数依次为旧版提示模块目录和新的 JSONL 输出路径，模型服务仅访问 127.0.0.1 的 21596 端口。

| 统计 | 调整前 | 调整后 |
| --- | ---: | ---: |
| 输入组数 | 50 | 50 |
| 输出 token 合计 | 5140 | 3462 |
| 触及生成长度上限 | 22 | 14 |

输出缩短不能说明正确率提高。按原始记录顺序抽查如下。

| 组号 | 现象与处理 |
| --- | --- |
| 01、19、38、42 | 问候更短，追问只答 B 的值，两台超时不判正常，拒绝后不执行 |
| 07、28–32 | TTL 概念有误，部分 MongoDB / Redis 内容与要求不匹配。不能将模型生成视为已执行，仍需目标模型复核 |
| 10、33、34 | 出现无来源时延、未按要求列表或复述任务约定。已增加无工具证据时部分数值单位检查、表格结构检查和修订，不覆盖所有编造 |
| 16–18、20–23 | 部分追问复述原文或臆测界面，需完整对话历史与目标模型复测 |
| 40、41、47–50 | 复述内部规则或达到长度上限。显式交付物现有本地自检可触发有限修订 |
| 43、45 | 断线后误报将执行，回滚成功误报发布成功。已将典型错误加入主进程修正与回归，结果最终依赖实际回执 |

## A01–A20 的证据与限制

| 编号 | 已验证 | 仍需补充 |
| --- | --- | --- |
| A01–04 | 表格指导、追问、缺失和超时区分、长字段、转义竖线、流式补齐与桌面渲染 | 窄屏复制到外部应用、真实多主机口径和大表汇总 |
| A05–10 | 咨询与委托分离、原生模态弹窗、重复点击、生产确认、退回、拒绝、过期、离线、窗口与策略校验、参数和计划变化、表格文字无权限 | 目标模型直连工具与多窗口并发演练 |
| A11–12 | 模拟 ACP 会话发现报告缺项并修订，检查占位链接，保留失败和同条件复验记录 | 文件存在性、真实引用可达性及真实配置语法修订闭环 |
| A13–15 | 验证失败、无关成功不能消除失败、审批与回执精确关联、无进展和预算停止 | 完整业务指标和依赖链复验 |
| A16–19 | 同轮重复提交、任务取消、目标变化、部分失败和缺回执的保守停止 | 跨进程故障注入、已满足目标的通用判断、逐目标自动重规划 |
| A20 | 沿用已有受控部署与恢复路径，模拟回滚不计发布成功 | 在可回收环境中对照授权与未授权恢复、复验实际业务 |

主要证据见 [回答测试](../../apps/desktop/src/main/ai/adaptive-response.test.ts)、[主进程测试](../../apps/desktop/src/main/ai/adaptive-engine.test.ts)、[任务服务测试](../../apps/desktop/src/main/services/agent-task.service.test.ts)、[运行时测试](../../apps/desktop/src/main/ai/agent-task/runtime.test.ts)和[桌面冒烟](../../apps/desktop/scripts/smoke-agent-task-progress.cjs)。

## 运行边界

- 普通短答不为选择风格追加模型调用。ACP 自检仅覆盖可识别的格式、部分章节、占位引用与限定工具检查。最多追加两轮，连续无进展提前停止。主进程核对执行证据，文本纠错只覆盖部分表述，不能代替通用真实性验证。
- 执行依赖应用受管工具。无受控预览和回执的原生 ACP 写权限请求拒绝。生产或高风险动作需再次勾选，只有本次批准有效。审稿确认只在当前界面标记，退回修改不授予执行权限。
- 只读复验限定同一检查和目标。变更结果未知、拒绝、审批记录不可用或部分成功时停止，不自动补写或扩大恢复范围。范围调整需先停止当前任务。长期偏好 T116-7 暂缓。
- 主进程和渲染层均有改动。重新启动 npm.cmd run dev 后生效。
