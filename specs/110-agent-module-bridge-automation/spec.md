# 110 资源与自动化模块打通

依据 [261219 新功能开发计划](../../docs/261219新功能开发计划.md) 阶段 7、第 18 和 20 节，验收桌面直连模式的 Agent 任务。Copilot 不增加连接或工具权限。

## 能力盘点

下表按现有代码核对。页面来自 `apps/desktop/src/renderer/src/components`，控制器和服务列省略 `.controller.ts` 与 `.service.ts`。括号内为本轮目录操作数。

| 页面与模块 | 控制器 / 服务 | 复用入口 | 补齐项和写入边界 |
|---|---|---|---|
| ConnectionTree、ConnectionDialog 连接（7） | connection / connection、connection-io | ops_list_connections | 分组及凭据状态、连接测试、创建、改名分组、删除、导出、导入。凭据、主机身份与高级字段由本地表单处理 |
| InfraView 基础设施（9） | infra / infra、infra.kube、infra.s3 | 107 的 SSH 集群和 115 的 K8s 图谱、工作负载工具 | 本地目标目录、资源与作业，扩缩容、镜像、回退和对象传输或指定版本删除。GPU 从 Pod 资源详情和日志提取已有线索 |
| StorageGovernanceView 存储（2） | storage / storage-governance、storage-governance.model | ops_storage_scan、ops_storage_cleanup | 预览保留规则和审批后预填本次扫描策略。页面没有持久化策略或定时清理引擎 |
| InsightsView 资源依赖（1） | insights / insights、domain/resource-relations | 原关系分组 | 只读刷新，仅返回授权两端，参考关系不能扩权 |
| ServiceTopologyPanel 服务拓扑（1） | incident / incident-topology、service-impact | ops_incident_topology、ops_incident_impact | 脱离事件也能读取有效且允许 Agent 的已选拓扑。修改授权关系保留在本地 |
| InspectionView 巡检（2） | inspection / inspection、inspection-templates | ops_create_inspection_plan、ops_task_history | 模板和立即只读巡检，按目标修订查询，数据库结果只保留行数和状态 |
| ScheduledView 定时任务（8） | scheduled / scheduler、scheduled-task.model | 内置巡检计划及历史查询 | 列表或单项、运行记录、cron 验证、保存、启停、立即提交、删除。删除连同运行记录需审批 |
| RunbooksView、RunbookEditor 手册（4） | runbook / runbook、runbook.model | ops_runbook_list、ops_runbook_detail、ops_runbook_run | 只读模板草稿、版本发布和删除、版本及执行记录。自定义写步骤仍由原编辑器管理 |
| WorkflowView 编排（4） | workflow / workflow、workflow.engine | ops_workflow_start、ops_workflow_list | 检查或发布核验草稿、取消、续跑和关联真实部署回执。部署等待点不能跳过 |
| MaintenanceView 专项（13） | maintenance / maintenance、maintenance.database、maintenance.snapshot | 原本地文件选择和检查器 | 已选数据库检查及历史、容量、公开证书、配置差异、账号和补丁清单、快照演练与隔离副本管理。未开放全库 CA 遍历 |
| ReleaseCenterView 发布（9） | release / release、release.webhook | 原 9 个 ops_release_* 和 108 的 4 个 ops_project_release_* | 简单应用创建与配置、工单申请和撤回、冻结窗口查询与增改删、Webhook 状态和本机配置。审批人决策、远程监听与密钥管理留在原页面 |

## 契约

- `ops_module_catalog` 可传 page 查看该模块 action、params、审批、管理授权和目标页面。现有专用工具优先。目录显示 60 项操作，不额外复制业务引擎。
- `ops_module_query` 和 `ops_module_preview` 只接受 action 与 params，逐项验证必填项和允许字段。查询只返回必要摘要与 evidenceRef。预览返回前后状态、环境、目标、计划编号、哈希及两分钟有效期。
- `ops_module_apply` 只接受原 planId 和 planHash，必须处于原任务和授权范围，申请单次审批，审批前后重新生成计划并核对状态。生产环境二次确认。失败、过期、治理禁用、越界、重放、凭据入参及空回执不能标为成功。
- `ops_module_open` 打开允许页面，已有连接编辑必须命中当前授权。任务页面显示工作区引用。任务提交、操作核验与最终业务状态分开说明。
- 已有连接仍须勾选，模块管理不扩大连接选择范围。全局设置、新建与导入、本地基础设施和全局手册维护需要额外选择模块管理。事件交接不得同时携带模块管理授权。
