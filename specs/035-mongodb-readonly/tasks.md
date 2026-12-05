# 035 MongoDB 只读接入任务

- [x] T1 spec 与任务清单：`specs/035-mongodb-readonly/`
- [x] T2 依赖与共享契约：`mongodb` 驱动、连接字段、Mongo API 类型、AI 工作区动作
- [x] T3 连接串与只读守卫：URI 解析、filter / pipeline 递归校验、纯函数测试
- [x] T4 连接器与服务：find / aggregate / count / distinct、对象浏览、超时与归一化
- [x] T5 连接管理：校验、测试、导入导出、去重键、IPC 与 preload
- [x] T6 渲染层：连接表单、连接树、命令面板、Mongo 工作区、标签状态与历史
- [x] T7 AI：`ops_mongodb_find` / `ops_mongodb_aggregate` 与工作区推送
- [x] T8 测试：URI、守卫、归一化、契约与回归
- [x] T9 验证与文档：typecheck / test / build；更新 014 与开发计划

## 验证记录

* `npm run typecheck`：通过。
* `npm test`：52 个文件通过、3 个集成文件跳过；411 passed / 25 skipped。
* `npm run build`：通过；`mongodb` 由 externalizeDepsPlugin 外置，主进程与渲染层构建正常。
* 驱动探测：`mongodb@7.9.1` 在 Node 24 加载正常，无原生模块；无服务时 `MongoServerSelectionError` 在 500ms 内返回。
* 集成验证：Docker `mongo:7` + `MONGODB_URI` 门控测试通过 6 项：连接测试、数据库 / 集合 / 视图 / 索引浏览、find 过滤排序截断、aggregate、count、distinct。常规 `npm test` 中该文件自动跳过。
* 未验证：权限不足回退、TLS、副本集与 Atlas 连接串需在验收阶段用对应环境补测。

## 人工验收记录（61–66）

* 61 无结果时导出禁用：修复 JSON 按钮的禁用条件（与 CSV 统一为 `!result || result.rows.length === 0`）；0 条结果时两个按钮均为 disabled，通过。
* 62 历史去重：连续执行相同 `find shop.orders { "code": "NOT-EXIST" }` 未新增重复项，通过。
* 63 历史回填：点击历史项后 Filter 回填、结果区重置为「尚未执行」并关闭历史面板，通过。
* 64 历史隔离与清空：历史按 `connectionId` 过滤；点击垃圾桶后立即显示「暂无记录」，通过。
* 65 历史持久化：正常关闭并重启应用后历史仍在（localStorage `ops:mongo-history:v1`，上限 100 条），通过。
* 66 大结果截断：`shop.huge` limit 1 显示「1 条 · 已截断」，JSON 视图为 `{"truncated":true,"message":"结果超过 5 MB，请缩小查询范围后重试"}`，表格单元格截断并带省略号，通过。

验收备注：此前通过受限沙箱启动 `npm run dev` 时，Electron 无法写入 userData 下的 Local Storage，历史在重启后丢失；改为正常权限启动后持久化正常，非应用缺陷。

## 人工验收记录（67–83）

* 67 AI 连接清单：`ops_list_connections` 仅返回当前作用域内的 mongodb 连接，含地址、库、环境与 `readonly: true`，不含账号密码，通过。
* 68 AI find：在 Agent 模式真实请求「查询 shop.orders 前 2 条」，模型调用 `ops_mongodb_find`，结果自动切换到工作区 orders 集合并显示 2 条，通过。
* 69 AI aggregate：请求按 status 分组统计，模型调用 `ops_mongodb_aggregate`，工作区显示 paid 2 / unpaid 1，通过。
* 70 写操作拒绝：请求删除 `status = unpaid` 文档，模型明确拒绝，说明仅有 find/aggregate 且连接只读，并用 aggregate 做只读影响面统计，通过。
* 71 作用域隔离：请求查询同名的 MySQL 连接，模型无法切换，仅能看到作用域内的 mongodb 连接，通过。
* 72 只读与审计：AI 回执只含行数/耗时/是否截断，不回传文档内容；`ai-audit.jsonl` 记录 `ops_mongodb_find`、`ops_mongodb_aggregate`、`ops_list_connections` 等调用，通过。
* 73 结果落地：AI 查询结果自动写入对应 MongoDB 标签，并切换数据库/集合与操作类型，通过。
* 74 命令面板入口：Ctrl+K 搜索 mongo 可过滤到 mongodb 连接并回车打开，通过。
* 75 连接展示：连接树显示 `mongodb 127.0.0.1:27018 · shop` 与 MONGODB 标签，不显示账号密码，通过。
* 76 标签复用：命令面板再次打开同一连接、关闭后重开，均只有一个 mongodb 标签，通过。
* 77 关闭重开重置：关闭标签后重新打开，结果区为「尚未执行」、历史面板关闭，通过。
* 78 Mongo 标签不持久化：重启后 Mongo 标签不恢复，通过。
* 79 活动标签回退：MySQL 标签 + 活动 Mongo 标签重启后，仅恢复并激活 MySQL 标签，通过。
* 80 连续执行：连续执行 10 次 aggregate 查询，界面保持响应、结果与统计正常更新，通过。
* 81 切换对象：通过「对象」面板切换集合到 wide 后执行，结果按新集合返回（0 条），通过。
* 82 错误恢复：pipeline 输入 `[ {` 提示「pipeline 不是合法 JSON：Expected property name…」；改为 `[ { "$limit": 1 } ]` 后正常返回 1 条，通过。
* 83 副本集 / 多节点连接串：当前环境无副本集，**待环境补测**。
