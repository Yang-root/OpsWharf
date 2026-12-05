# 016 SQL 结果集交互（P5.2.1）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 本 spec 覆盖 P5.2「SQL 工作台进阶」的第一个增量：结果集交互与分页。

## 1. 背景与目标

当前 SQL 结果区只能查看前 500 行，无法排序、筛选、复制单元格，也没有翻页能力；P5.1 已让 MySQL 与 PostgreSQL 共用查询链路，结果集交互可以统一实现。

目标：

* 结果表支持按列排序、按列筛选、单元格复制与选中。
* 超过 500 行的 SELECT 结果支持上一页/下一页，不再只能看到第一页。
* 导出使用当前可见（筛选 + 排序后）的数据。
* 不改变只读守卫、AI 工具与写操作链路。

## 2. 范围（做 / 不做）

### 做

1. 列排序：点击表头在升序 / 降序 / 取消之间切换；空值始终排在最后。
2. 列筛选：选择列、操作符（包含 / 等于 / 不等于 / 大于 / 小于）与值，实时过滤当前页数据；显示命中行数并可清除。
3. 单元格复制：单击选中，双击复制；工具栏提供「复制选中」按钮；复制内容为展示文本（NULL 复制为 `NULL`）。
4. 大结果分页：仅 SELECT 查询支持；每页 500 行，提供上一页 / 下一页与当前区间显示。
5. 导出 CSV / JSON 使用当前可见行（筛选、排序后）。
6. 分页请求复用只读守卫与 PG 会话只读；非 SELECT 查询不提供分页入口。

### 不做

* 服务端游标 / 流式读取（本增量使用只读子查询包装分页，后续可替换）。
* 多列排序、复杂条件组、筛选持久化。
* 结果固定、结果对比（留到后续增量）。
* 图表联动筛选（图表仍使用原始结果）。
* 写操作与 AI 工具行为变更。

## 3. 用户故事

1. 作为运维，我查询 10 万行订单后，可以点表头按金额降序查看当前页。
2. 作为运维，我输入 `status = failed` 筛选当前页，并导出筛选后的 CSV。
3. 作为运维，我双击某个单元格复制订单号，粘贴到工单里。
4. 作为运维，我点击「下一页」继续查看 500 行之后的数据，不需要改 SQL。
5. 作为运维，我执行 `SHOW TABLES` 时看不到分页按钮，行为与之前一致。

## 4. 界面与交互

### 4.1 筛选栏

结果区表格视图顶部新增一行：

* 列选择（默认「筛选列…」）、操作符选择、值输入框、命中计数、清除按钮。
* 未选择列或值为空时不生效。
* 修改筛选或排序时清空单元格选中状态。

### 4.2 表头排序

* 表头可点击，显示升序 / 降序 / 未排序图标。
* 排序只影响当前页展示；切页后保留排序与筛选条件。

### 4.3 单元格复制

* 单元格单击选中并高亮，双击复制并显示「已复制单元格」提示。
* 结果工具栏新增图标按钮「复制选中」，无选中时禁用。
* 单元格 `title` 提示「单击选中，双击复制」。

### 4.4 分页

* 仅 SELECT 查询显示分页控件；每页 500 行。
* 底部显示「第 1–500 行」或「第 501–1000 行」，以及上一页 / 下一页。
* 翻页时保留当前结果并显示加载状态；失败时在结果区展示错误，保留原结果。
* 非 SELECT 查询（SHOW / EXPLAIN / DESC）不显示分页。

### 4.5 导出

* CSV / JSON 导出使用当前可见行；筛选后为空时导出按钮禁用。

## 5. 接口契约

```ts
export interface QueryPageInfo {
  offset: number
  limit: number
  hasMore: boolean
}

export interface QueryResult {
  // 既有字段...
  /** 分页信息；SELECT 查询返回 */
  page?: QueryPageInfo
}

export interface QueryPageInput {
  connectionId: string
  sql: string
  offset: number
  /** 每页行数，默认 500，范围 1–2000 */
  limit?: number
}
```

* 新增 IPC `query:page`，preload 暴露 `window.api.query.page`。
* `query:run` 对 SELECT 结果附带 `page: { offset: 0, limit: 500, hasMore }`。
* `query:page` 仅接受单条 SELECT；在原始 SQL 末尾追加 `LIMIT <limit+1> OFFSET <offset>` 以保留 ORDER BY，取回后截断为 `limit` 行并计算 `hasMore`。已包含 `LIMIT` / `OFFSET` 的查询暂不支持翻页，返回明确提示。
* 非 SELECT 或非 MySQL / PostgreSQL 连接明确报错。

## 6. 数据模型

`SqlTab` 新增：

```ts
lastSql: string | null
sort: { column: string; direction: 'asc' | 'desc' } | null
filter: {
  column: string
  operator: 'contains' | 'equals' | 'notEquals' | 'gt' | 'lt'
  value: string
} | null
selectedCell: { row: number; column: number } | null
paging: boolean
```

* `lastSql` 为产生当前结果的 SQL，翻页使用它而不是编辑器最新内容。
* 重新执行、复制 Tab、AI 注入结果时重置排序、筛选、选中与分页状态。

## 7. 权限与安全

1. 翻页请求同样经过 `assertReadOnlySql`，只允许单条只读语句。
2. 仅 SELECT 可翻页；SHOW / EXPLAIN / DESC 不包装、不分页。
3. offset / limit 必须是整数，limit 限制 1–2000；SQL 中只拼接数字，不拼接用户文本。
4. PostgreSQL 翻页会话继续设置 `default_transaction_read_only = on`。
5. 复制只发生在渲染进程，不经过主进程，不落日志。

## 8. 验收标准

| 编号 | 类型 | 用例 | 预期 |
|---|---|---|---|
| P5.2-01 | 功能 | 点击列头排序 | 升序 / 降序 / 取消循环，空值在最后 |
| P5.2-02 | 功能 | 列筛选与清除 | 命中行数正确，清除后恢复全部 |
| P5.2-03 | 功能 | 单击 / 双击单元格 | 选中高亮；双击复制内容与提示正确 |
| P5.2-04 | 功能 | 1000 行 SELECT 翻页 | 第一页 500 行，下一页显示 501–1000 行 |
| P5.2-05 | 边界 | 恰好 500 行 / 501 行 | 前者无下一页，后者有下一页 |
| P5.2-06 | 功能 | SHOW / EXPLAIN | 无分页入口，结果正常显示 |
| P5.2-07 | 功能 | 筛选后导出 CSV / JSON | 只包含当前可见行 |
| P5.2-08 | 安全 | 翻页传入写 SQL / 非法 offset | 拒绝并提示，不执行 |
| P5.2-09 | 功能 | MySQL 与 PostgreSQL | 排序、筛选、复制、翻页行为一致 |
| P5.2-10 | 工程 | `npm run typecheck` / `npm test` / `npm run build` | 全部通过，既有测试不退化 |

## 9. 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 原 SQL 已含 LIMIT / OFFSET | 无法追加分页 | 明确提示不支持；用户去掉 LIMIT 后重试 |
| 初始查询仍全量读取后再截断 | 主进程内存压力 | 本增量先解决 UI 只持有 500 行；后续引入游标 |
| 筛选与排序只作用于当前页 | 跨页结果非全局有序 | 界面显示「当前页」语义；全局排序留到游标版本 |
| 剪贴板权限差异 | 复制失败 | 失败时提示，不静默 |
