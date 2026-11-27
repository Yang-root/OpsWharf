# 011 工作区效率（多 Tab、历史、导出、批量、分组）

## 背景与目标

010 完成后，单连接单 Tab、内存历史与逐台操作成为效率瓶颈。本 spec 在不扩大写权限的前提下补齐：

- 同一 MySQL 连接可开多个 SQL Tab，标题可重命名，结果与错误完全隔离；
- 查询历史落本地并跨重启保留，支持搜索、回填、清空；
- 结果支持 CSV / JSON 导出，并可一次性导出全部 SQL Tab 结果；
- 批量多主机：MySQL 只读查询 + SSH 固定指标采集，逐台汇总；
- 连接自定义分组，配置导入 / 导出（不含任何凭据）。

## 范围

**做**

- SQL Tab：连接单击复用已有 Tab；SQL 工具栏「+」新建同连接 Tab；双击 Tab 标题重命名；写操作确认仍使用真实连接名。
- 历史：localStorage `ops:sql-history:v1`，上限 100 条；成功查询与写操作后记录；搜索匹配 SQL / 连接名；一键清空；点击回填当前 Tab。
- 导出：单结果 CSV / JSON；全部 SQL 结果导出为 JSON 数据集数组；均由主进程保存对话框落盘。
- 批量：MySQL 批量只读查询（最多 10 台，串行，逐台成功/失败）；SSH 批量主机指标（固定模板）。
- 分组：连接新增可选 `group`；有分组按自定义分组展示，无分组仍按环境分组。
- 连接配置导入 / 导出：JSON，仅名称、类型、地址、端口、用户名、库、环境、分组、只读标记；导入按 `type+name+host+port` 去重。

**不做**

- SQL Tab 拖拽排序、固定 Tab、会话级恢复（重启后 Tab 不恢复）。
- 历史全文检索索引、按连接过滤、收藏。
- 批量写操作、批量 SFTP、批量隧道。
- 分组重命名 / 排序 / 嵌套；导入时恢复密码或私钥。

## 用户故事

1. 我在同一库上开多个 Tab 对比 SQL，结果互不覆盖。
2. 我把 Tab 改名为「慢查询排查」，关闭其他 Tab 不影响它。
3. 我搜索三天前的 SQL 并回填执行，重启应用后历史仍在。
4. 我把结果导出 CSV 给同事，或把多个 Tab 的结果一次导出 JSON。
5. 我选 5 台 MySQL 执行同一条 SELECT，逐台看到行数与失败原因。
6. 我选多台 SSH 采集负载/内存/磁盘，快速定位异常机器。
7. 我把连接按「订单系统」分组，导出配置给同事导入（对方需自行补密码）。
8. 我尝试在批量框执行 UPDATE，系统直接拒绝且不触达任何主机。

## 界面与交互

- **Tab 栏**：单击切换；双击 SQL Tab 标题进入重命名输入框（Enter 提交、Esc 取消）；右侧下载图标导出全部 SQL 结果（无结果时禁用）。
- **SQL 工具栏**：新增「+」新建同连接 Tab；历史按钮；CSV / JSON 导出按钮。
- **历史面板**：搜索框、清空按钮、条目显示连接名与时间，点击回填。
- **连接树**：顶部新增批量、导入、导出按钮；自定义分组带文件夹图标，环境分组保留圆点。
- **批量对话框**：MySQL / SSH 两个模式；连接多选；MySQL 显示 SQL 输入；结果区逐台展示。
- **连接对话框**：新增「分组（可选）」。

## 接口契约

| 通道 | 参数 | 返回 |
|---|---|---|
| `connections:exportConfig` | 无 | `ConnectionExportResult` |
| `connections:importConfig` | 无 | `ConnectionImportResult` |
| `query:batch` | `BatchMysqlInput` | `BatchMysqlResult` |
| `query:exportResult` | `ExportResultInput` | `ExportCsvResult` |
| `query:exportAll` | `ExportAllInput` | `ExportCsvResult` |
| `ssh:batchMetrics` | `BatchMetricsInput` | `BatchMetricsResult` |

```ts
export interface ConnectionSummary {
  // 既有字段
  group: string
}

export interface ConnectionPortable {
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  database: string
  env: Environment
  group: string
  readonly: boolean
}

export interface BatchMysqlInput { connectionIds: string[]; sql: string }
export interface BatchMysqlItem {
  connectionId: string
  name: string
  ok: boolean
  result?: QueryResult
  error?: string
  durationMs: number
}

export interface ExportDataset { name: string; columns: string[]; rows: QueryCell[][] }
export interface ExportAllInput { defaultName: string; datasets: ExportDataset[] }
```

- `query:batch` 在循环前调用只读守卫，任何写语句整批拒绝（P4-16）。
- 批量最多 10 个连接；SSH 批量只能采集固定指标，不接受命令。
- 导入导出取消时返回 `saved:false` / `{ imported:0, skipped:0 }`。

## 数据模型

- 历史：`localStorage['ops:sql-history:v1']`，JSON 数组，字段 `id/connectionId/connectionName/sql/at`，最多 100 条。
- 连接：`connections.json` 新增可选 `group`；旧数据缺失时按空字符串处理。
- 导出文件：`{ version: 1, exportedAt, connections: ConnectionPortable[] }`。
- 全部结果导出：`{ exportedAt, datasets: [{ name, columns, rows }] }`。

## 权限与安全

1. 连接导出不含 id、密码、私钥、口令；导入解析时丢弃额外字段，防止恶意文件注入凭据或 id。
2. 导入逐条校验类型、环境、端口、必填字段；非法条目跳过并计数。
3. 批量 MySQL 只读守卫在进入循环前执行；写语句不会连接到任何主机。
4. 批量 SSH 只执行固定指标模板，不接收自定义命令。
5. 历史仅保存 SQL 文本与连接名，不保存结果集、密码或连接串。
6. 重命名只影响显示名，写操作二次确认仍比对连接真实名称。
7. CSV 导出保持 BOM 防中文乱码；JSON 导出按对象数组输出。

## 验收标准

- [ ] `npm run typecheck`、`npm test`、`npm run build` 通过。
- [ ] 单测：连接导出不包含敏感字段；导入解析丢弃额外字段并跳过非法条目；历史解析容错、上限与搜索。
- [ ] P4-13 同连接多 Tab：结果互不串台，关闭一个不影响其他。
- [ ] P4-14 历史持久化：重启后可搜索与回填。
- [ ] P4-15 批量多主机：逐台返回结果与失败原因。
- [ ] P4-16 批量写语句：整批拒绝，目标机无请求。
- [ ] 重命名后写操作确认仍使用连接名。
- [ ] 全部结果 JSON 可打开，数据集名称与 Tab 名一致。
- [ ] 连接导入后无密码，导入重复项被跳过。

## 风险与待定

- dev（http://localhost）与打包（file://）localStorage 不同源，历史不互通；同一形态重启可保留。
- 历史上限 100 条，超出后淘汰最旧；后续可加按连接过滤。
- 全部结果导出仅 JSON，避免 CSV 多数据集歧义。
- 批量串行执行，10 台大查询耗时较长；后续可评估并发与取消。
- 连接导入按四元组去重，改名后可重复导入。
