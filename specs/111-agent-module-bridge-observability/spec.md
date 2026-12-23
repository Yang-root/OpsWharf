# 111 监控、知识与设置模块打通

依据 [261219 新功能开发计划](../../docs/261219新功能开发计划.md) 阶段 8。值班人员可在 Agent 任务中检查异常、处理通知、记录交接事项、提交待审核手册、管理本地偏好与当前模型。

## 契约与范围

沿用 110 的五个 ops_module 工具，增加 dashboard、trends、insights、alerts、diagnosis、fault、handover、knowledge、settings 页面。查询返回 evidenceRef，变更必须先预览再按计划编号和哈希逐次审批。已有连接需要明确选择，管理类操作额外要求模块管理。只读任务不得执行写入。未知结果交原页面核查。

- 资源健康、趋势图、分析规则和报告仅按授权连接取证，拓扑与实时诊断走已有工具。诊断剧本沿用内置目录。
- 告警支持已读确认、连接级规则、已有飞书渠道配置、限时静默及测试回执。Webhook 和签名由用户在本地录入。
- 故障沿用验证结果与停止跟踪语义。交接班事项独立保存，支持确认和到期提醒。
- Markdown 先停用后单独审批发布，限制连接与环境，检查写入冲突。复盘来源由原流程管理。学习循环留给 112。
- 偏好读取、修改、备份与恢复默认限原偏好字段。模型切换限本机已配置项，禁止模型传入密钥或替换服务地址。

## 验收

验证正常链路、空数据、越界、审批拒绝与过期、冲突、敏感信息隔离、部分失败和页面跳转。真实外部发送、集群和生产变更不在本地冒烟范围。

## 能力矩阵

原 108 个工具的数量和顺序保持不变。以下 38 项操作扩展已有模块目录，合计 20 个页面、98 项操作。每行省略与页面同名的操作前缀，例如 `alerts.ack` 表示确认一条通知。

| 页面 | 只读 | 变更 | 服务及权限 |
|---|---|---|---|
| dashboard 资源图谱 | health | — | dashboard、scheduler、alert 的历史状态与最近采样。实时集群图、节点和边使用已有 ops_k8s_graph_*、topology、dependencies |
| trends 趋势 | report | — | 与 TrendsView 共用 trend-data，7/14/30 天，最近 200 条记录。跨范围或无目标明细的批次不计入。来源失败标记 null |
| insights 运维分析 | rules、evidence、logs | draft | insights 服务的环境规则、已有报告、目标日志分组统计。单指标清单草稿需模块管理，人工审核仍在原页面 |
| alerts 告警通知 | list、rules、channel | ack、ruleSave、ruleRemove、channelSave、channelTest | alert 服务处理单条已读和连接级规则。feishu 服务的全局配置、静默和测试需模块管理，变更需二次确认 |
| diagnosis 诊断剧本 | templates | — | 当前服务管理内置剧本，执行走 ops_run_diagnosis |
| fault 故障处理 | policies、verify | policySave、close | fault 服务。非生产 Compose 监测可创建和更新。生产、HTTP 与自动恢复策略保留原页面。停止跟踪转人工，恢复走专用工具 |
| handover 交接班 | notes | save、confirm | 报告走 ops_handover_report，另存本机事项。支持编辑、关联本轮模块证据、设置带时区的到期时间和确认。桌面运行时每分钟检查提醒，最多保留 500 项，优先淘汰最早已确认记录 |
| knowledge 知识库 | list、evaluate | create、import、edit、publish、disable、remove | knowledge 服务及现有 Markdown 解析、索引和版本冲突规则。限完整授权的连接绑定手册。评测返回指定关键词在前 20 项中的排名与分数 |
| settings 设置 | preferences、models | save、reset、backup、restore、activate、modelLimits | 需模块管理。偏好走现有备份格式与渲染层状态，模型走 ai-model-settings 服务。模型修改二次确认，当前提供商下次启动生效 |

## 操作示例

1. 在任务范围中选中测试连接，要求 Agent 查看未读告警，比较近 14 天趋势，按拓扑定位并选择可用诊断剧本。每次查询都有证据编号。
2. 明确要求创建交接待办并引用本轮模块证据。核对目标、正文和时间后批准，在交接班页面确认事项。
3. 将核实后的步骤保存为停用手册，在知识库检查正文，执行关键词评测，再单独审批发布。正文编辑会重新停用。原始文件路径和通知密钥均不进入模块回执。
