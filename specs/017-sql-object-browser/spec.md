# 017 SQL 对象浏览器（P5.2.2）

> 上游：[014 中级阶段 P5 路线图](../014-p5-roadmap/spec.md)
> 本 spec 覆盖 P5.2「SQL 工作台进阶」的第二个增量：库 / 表 / 列只读浏览与生成查询。

## 1. 背景与目标

完成结果集交互后，SQL 工作区仍需要用户自己记住库名、表名与列名。P5.2.2 增加对象浏览器：

* 在 SQL 工作区内只读浏览命名空间（MySQL 数据库 / PostgreSQL Schema）、表 / 视图、列信息。
* 点击表可查看列；双击表或点击「生成 SELECT」把带方言引号的查询写入编辑器。
* 只做元数据浏览，不提供建表、改表、删表等 DDL 入口。

## 2. 范围（做 / 不做）

### 做

1. SQL 工作区头部新增「对象」按钮，打开 / 关闭左侧对象抽屉。
2. 命名空间：
   * MySQL：列出可访问数据库，标记当前连接数据库。
   * PostgreSQL：列出当前连接数据库下的用户 Schema（排除系统 Schema），标记 `public`。
3. 表 / 视图：显示名称与类型，支持搜索、刷新、最多 1000 条。
4. 列：显示列名、类型、是否可空、是否主键；最多 500 条。
5. 生成查询：双击表或点击「生成 SELECT」，按方言引用标识符，写入当前 Tab 编辑器并提示。
6. 加载中 / 空列表 / 无权限错误均有明确提示。

### 不做

* 索引、外键、触发器、函数、存储过程浏览。
* 建表 / 改表 / 删表 / 编辑注释等写操作。
* PostgreSQL 跨数据库切换（对象浏览限定当前连接数据库）。
* ER 图、数据预览、表数据直接编辑。
* 对象浏览结果缓存到磁盘。

## 3. 用户故事

1. 作为运维，我打开对象浏览器，看到当前 MySQL 连接下的数据库并切换到另一个库。
2. 作为运维，我搜索 `order`，展开 `orders` 表查看列类型与主键。
3. 作为运维，我双击 `orders`，编辑器生成带反引号的 `SELECT * FROM \`shop\`.\`orders\` LIMIT 100;`。
4. 作为 PostgreSQL 用户，我在 Schema 列表中切换 `public` / `app`，查看表结构。
5. 作为只读账号，我没有权限查看某库时看到明确错误，而不是空白或崩溃。

## 4. 界面与交互

### 4.1 入口与布局

* SQL Tab 头部工具区新增「对象」按钮（图标 + 文案），再次点击关闭。
* 抽屉固定在 SQL 工作区左侧，宽度 256px，覆盖编辑器区域，带关闭按钮与阴影。
* 抽屉内部自上而下：标题栏、命名空间选择、表搜索、表列表、列区域。

### 4.2 命名空间

* 下拉选择：MySQL 标签「数据库」，PostgreSQL 标签「Schema」。
* 首次打开自动选中当前命名空间并加载表。
* 切换命名空间清空表 / 列选择并重新加载。

### 4.3 表与列

* 表列表显示图标、名称、`VIEW` 徽标；搜索按名称包含匹配。
* 单击表展开列信息；再次单击收起。
* 列行显示列名、类型、`PK` 徽标、`NULL` 徽标。
* 双击表生成查询；表行右侧提供「生成」按钮。
* 刷新按钮重新加载当前命名空间的表。

### 4.4 生成查询

* MySQL：``SELECT *\nFROM `库`.`表`\nLIMIT 100;``
* PostgreSQL：`SELECT *\nFROM "schema"."表"\nLIMIT 100;`
* 标识符内的反引号 / 双引号按方言转义。
* 写入编辑器后关闭抽屉并提示「已生成查询」。

## 5. 接口契约

```ts
export interface SqlObjectConnectionInput {
  connectionId: string
}

export interface SqlObjectTablesInput {
  connectionId: string
  namespace: string
}

export interface SqlObjectColumnsInput {
  connectionId: string
  namespace: string
  table: string
}

export interface SqlObjectNamespace {
  name: string
  kind: 'database' | 'schema'
  isCurrent: boolean
}

export interface SqlObjectTable {
  name: string
  type: 'table' | 'view'
}

export interface SqlObjectColumn {
  name: string
  type: string
  nullable: boolean
  primaryKey: boolean
}
```

新增 IPC：

| 通道 | 入参 | 返回 |
|---|---|---|
| `sqlObjects:namespaces` | `SqlObjectConnectionInput` | `SqlObjectNamespace[]` |
| `sqlObjects:tables` | `SqlObjectTablesInput` | `SqlObjectTable[]` |
| `sqlObjects:columns` | `SqlObjectColumnsInput` | `SqlObjectColumn[]` |

preload 暴露 `window.api.sqlObjects`。

## 6. 数据模型

* 只读取连接配置与密码解密结果，不新增持久化表。
* MySQL 命名空间 = `SHOW DATABASES` / `information_schema`。
* PostgreSQL 命名空间 = `information_schema.schemata`，排除 `pg_catalog`、`information_schema`、`pg_toast%`、`pg_temp%`。

## 7. 权限与安全

1. 只接受 `mysql` / `postgres` 连接；其他类型直接拒绝。
2. 元数据查询全部使用参数化语句（MySQL `?` / PostgreSQL `$1`），不拼接用户输入。
3. PostgreSQL 元数据会话同样设置 `default_transaction_read_only = on`。
4. 不返回密码、连接串或表数据；仅返回名称、类型、可空、主键标记。
5. 系统 Schema 默认过滤，避免暴露内部对象；MySQL 系统库仍列出但只读。
6. 列表设置上限：命名空间 500、表 1000、列 500。

## 8. 验收标准

| 编号 | 类型 | 用例 | 预期 |
|---|---|---|---|
| P5.2-11 | 功能 | MySQL 打开对象浏览器 | 自动选中当前库，表列表加载 |
| P5.2-12 | 功能 | 切换数据库 / Schema | 表列表刷新，错误清空 |
| P5.2-13 | 功能 | 搜索表并展开列 | 命中正确，列类型 / PK / NULL 正确 |
| P5.2-14 | 功能 | 双击表生成 SELECT | 编辑器内容带正确方言引号与 LIMIT 100 |
| P5.2-15 | 安全 | 标识符含引号 / 反引号 | 正确转义，不产生注入 |
| P5.2-16 | 边界 | 只读账号无权限 / 连接断开 | 抽屉内显示可读错误，工作区不崩溃 |
| P5.2-17 | 边界 | 空库 / 空 Schema | 显示空状态提示 |
| P5.2-18 | 安全 | Redis / SSH 连接 | 服务层拒绝，不执行元数据查询 |
| P5.2-19 | 工程 | `npm run typecheck` / `npm test` / `npm run build` | 全部通过 |

## 9. 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 元数据权限不足 | 列表为空或报错 | 明确提示，保留手动输入 SQL 路径 |
| 大型库表数量多 | 抽屉卡顿 | 服务端上限 + 前端搜索 |
| PostgreSQL Schema 与「库」概念差异 | 用户误解 | 界面按方言显示「数据库」/「Schema」 |
| 标识符包含特殊字符 | 生成 SQL 语法错误 | 按方言双写转义并补单元测试 |
