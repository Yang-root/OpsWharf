# 058 实施计划

## 分层

| 层 | 文件 | 内容 |
|---|---|---|
| 共享契约 | `src/shared/api.ts` | 知识文档/章节/来源状态/检索入参/命中/引用/冲突/统计、DesktopApi `knowledge` |
| 模型 | `src/main/services/knowledge.model.ts` | Markdown frontmatter 与章节解析、复盘映射、元数据校验、分词与评分、片段、适用范围、历史/过期/冲突、无答案状态 |
| 仓储 | `src/main/models/knowledge.repository.ts` | Markdown 知识文档读写、结构校验、数量上限 |
| 服务 | `src/main/services/knowledge.service.ts` | 依赖注入聚合复盘与 Markdown、来源失败显式化、scope 裁剪、检索、导入/更新/删除、详情 |
| 控制器 | `src/main/controllers/knowledge.controller.ts` | `knowledge:library` / `detail` / `search` / `pickImport` / `update` / `remove`，文件选择与大小校验 |
| 入口 | `src/main/index.ts` | 注册控制器 |
| 桥接 | `src/preload/index.ts` | `api.knowledge.*` |
| Agent | `src/main/ai/mcp/tools.ts` | 只读工具 `ops_knowledge_search`，`guarded` 审计，scope 前置 |
| 界面 | `src/renderer/src/components/knowledge/KnowledgeBaseView.tsx` | 检索、筛选、列表、详情、引用定位、导入/删除与提示横幅 |
| 界面 | `src/renderer/src/components/knowledge/KnowledgeMetadataDialog.tsx` | Markdown 元数据编辑 |
| 导航 | `ui.store.ts`、`IconRail.tsx`、`App.tsx` | 新增 `knowledge` 视图与知识库入口 |

## 关键决策

- **按需建索引**：每次检索从本地来源重建内存索引，避免索引过期；数据量上限 100 份文档，成本可控。
- **不做向量检索**：首期用中文二元组 + 拉丁词 + 标题权重，满足小规模手册与复盘的召回；不引入外部依赖。
- **过滤先于评分**：scope、历史、环境、连接、项目、版本、条件先裁剪，再计算关键词得分；排除数量显式统计。
- **过期与历史必须显形**：`superseded` 默认隐藏，`expired` 仍可命中但标记；全部命中为非有效状态时返回 `stale-only`。
- **冲突只提示**：同名同范围多有效版本、同事件多有效条目只生成冲突项，不自动挑选或合并。
- **Markdown 是不可信输入**：frontmatter 与正文只解析为纯文本；不渲染 HTML、不打开链接、不执行脚本；界面固定提示不要导入凭据。
- **元数据可修正、正文不可编辑**：导入后允许编辑标题/版本/环境/项目/连接/条件/维护人/状态/有效期；正文以文件为准，重新导入同一路径即更新。
- **复盘只读**：057 知识条目自动进入索引，本功能不能修改或删除。
- **Agent 只读**：工具不提供写入路径；文档内指令不改变 scope 或审批。
- **范围语义**：不限定连接的文档视为通用资料；显式连接超出 scope 直接拒绝。

## 测试

- `knowledge.model.test.ts`：frontmatter（中英文键、非法值）、章节拆分与父级路径、复盘映射、元数据校验、分词、评分排序、片段、过滤与排除统计、scope、历史/过期、冲突、无答案/仅过期状态、上限截断。
- `knowledge.service.test.ts`：依赖注入聚合、来源失败、scope 裁剪与拒绝、检索、导入与同路径更新、连接名解析、元数据更新、删除限制、详情。
- `knowledge-tool.test.ts`：工具存在、scope 外显式连接拒绝、按 scope 返回、提示文案。
- `npm run typecheck`、`npm run build`、`npm test` 全量回归。
- 界面走查：知识库入口、导入 Markdown、检索与筛选、引用定位、编辑元数据、删除、空结果/冲突/过期提示。
