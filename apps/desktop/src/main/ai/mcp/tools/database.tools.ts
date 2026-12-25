import type { McpToolDefinition } from '../server'
import type { ChartAggregation, ChartSort, ChartSpec, ChartType, QueryResult } from '../../../../shared/api'
import { readConnections } from '../../../models/connection.repository'
import { command as runRedisCommand, executeRedisWriteCommand, getOverview, inspect, inspectRedisWrite, scan } from '../../../services/redis.service'
import { assertReadOnlyRedisCommand } from '../../../services/redis-guard'
import { executeMysqlWrite, executePostgresWrite, inspectMysqlWrite, inspectPostgresWrite, runQuery } from '../../../services/query.service'
import { aggregateDocuments, findDocuments } from '../../../services/mongodb.service'
import { compareSqlPlans, explainSql } from '../../../services/sql-optimize.service'
import { buildToolPreviewSummary } from '../../../services/change-preview.service'
import { computeChangePlanHash, sha256Hex } from '../../../services/change-preview.model'
import { redactParamsForHash } from '../../../services/change-preview.adapters'
import type { OpsToolContext } from './context'
import { PREVIEW_KEYS, summarizeOptimization, summarizeQueryResult, summarizeMongoResult, optionalObject, CHART_TYPES, CHART_AGGREGATIONS, CHART_SORTS, hasNumericValue, CONNECTION_ID, requiredString, optionalString, optionalNumber, requiredDb } from './helpers'

export function createDatabaseTools(context: OpsToolContext): McpToolDefinition[] {
  const { options, artifacts, targetRevision, guarded, guardedWrite } = context
  /** SQL 只读查询：MySQL 与 PostgreSQL 共用落工作区与摘要逻辑，按连接类型分发执行。 */
  function sqlQueryHandler(name: string): (input: Record<string, unknown>) => Promise<unknown> {
    return guarded(name, async (input) => {
      const connectionId = requiredString(input, 'connectionId')
      const sql = requiredString(input, 'sql')
      try {
        const revision = await targetRevision(connectionId)
        const result = await runQuery({ connectionId, sql })
        const resultId = artifacts.save(connectionId, revision, sql, result)
        options.publishWorkspace?.({ kind: 'sql_result', connectionId, sql, result })
        return { ...summarizeQueryResult(result), resultId }
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        options.publishWorkspace?.({ kind: 'sql_error', connectionId, sql, error: message })
        throw cause
      }
    })
  }

  /** MongoDB 只读查询：结构化参数直传服务层，结果推送 Mongo 工作区。 */
  function mongoFindHandler(): (input: Record<string, unknown>) => Promise<unknown> {
    return guarded('ops_mongodb_find', async (input) => {
      const connectionId = requiredString(input, 'connectionId')
      const database = requiredString(input, 'database')
      const collection = requiredString(input, 'collection')
      const filter = optionalObject(input, 'filter')
      const projection = optionalObject(input, 'projection')
      const sort = optionalObject(input, 'sort')
      const limit = optionalNumber(input, 'limit')

      const result = await findDocuments({
        connectionId,
        database,
        collection,
        ...(filter ? { filter } : {}),
        ...(projection ? { projection } : {}),
        ...(sort ? { sort } : {}),
        ...(limit !== undefined ? { limit } : {})
      })
      options.publishWorkspace?.({
        kind: 'mongo_result',
        connectionId,
        database,
        collection,
        operation: 'find',
        input: JSON.stringify(filter ?? {}, null, 2),
        ...(limit !== undefined ? { limit } : {}),
        result
      })
      return summarizeMongoResult(result)
    })
  }

  function mongoAggregateHandler(): (input: Record<string, unknown>) => Promise<unknown> {
    return guarded('ops_mongodb_aggregate', async (input) => {
      const connectionId = requiredString(input, 'connectionId')
      const database = requiredString(input, 'database')
      const collection = requiredString(input, 'collection')
      const rawPipeline = input.pipeline
      if (!Array.isArray(rawPipeline)) throw new Error('参数 pipeline 必须是 JSON 数组')
      const pipeline = rawPipeline as Record<string, unknown>[]
      const limit = optionalNumber(input, 'limit')

      const result = await aggregateDocuments({
        connectionId,
        database,
        collection,
        pipeline,
        ...(limit !== undefined ? { limit } : {})
      })
      options.publishWorkspace?.({
        kind: 'mongo_result',
        connectionId,
        database,
        collection,
        operation: 'aggregate',
        input: JSON.stringify(pipeline, null, 2),
        ...(limit !== undefined ? { limit } : {}),
        result
      })
      return summarizeMongoResult(result)
    })
  }

  return [
    {
      name: 'ops_list_connections',
      description:
        '列出本机保存的运维连接（MySQL / PostgreSQL / SQLite / MongoDB / Redis / SSH）的元数据，不包含密码、私钥或文件内容。返回的 id 用于其他工具。当前任务有作用域时只返回授权范围内的连接。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler: guarded('ops_list_connections', async () => {
        const items = await readConnections()
        const scope = options.scope()
        return items
          .filter((item) => scope === null || scope.has(item.id))
          .map((item) => ({
            id: item.id,
            name: item.name,
            type: item.type,
            host: item.host,
            port: item.port,
            database: item.database,
            env: item.env,
            readonly: item.readonly
          }))
      })
    },
    {
      name: 'ops_mysql_query',
      description:
        '在指定 MySQL 连接上执行只读查询。仅允许单条 SELECT / SHOW / EXPLAIN / DESC 语句，禁止写操作与多语句。执行结果会自动写入工作区 SQL 结果表，本工具只返回元数据摘要；回复中不要重复 SQL 或数据行。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          sql: { type: 'string', description: '单条只读 SQL' }
        },
        required: ['connectionId', 'sql'],
        additionalProperties: false
      },
      handler: sqlQueryHandler('ops_mysql_query')
    },
    {
      name: 'ops_postgres_query',
      description:
        '在指定 PostgreSQL 连接上执行只读查询。仅允许单条 SELECT / SHOW / EXPLAIN / DESC 语句，禁止写操作与多语句。执行结果会自动写入工作区 SQL 结果表，本工具只返回元数据摘要；回复中不要重复 SQL 或数据行。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          sql: { type: 'string', description: '单条只读 SQL' }
        },
        required: ['connectionId', 'sql'],
        additionalProperties: false
      },
      handler: sqlQueryHandler('ops_postgres_query')
    },
    {
      name: 'ops_sqlite_query',
      description:
        '在指定 SQLite 连接上执行只读查询。仅允许单条 SELECT / EXPLAIN，禁止写操作、DDL、多语句、ATTACH 与 PRAGMA；驱动层另有只读白名单兜底。执行结果会自动写入工作区 SQL 结果表，本工具只返回元数据摘要；回复中不要重复 SQL 或数据行。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          sql: { type: 'string', description: '单条只读 SQL' }
        },
        required: ['connectionId', 'sql'],
        additionalProperties: false
      },
      handler: sqlQueryHandler('ops_sqlite_query')
    },
    {
      name: 'ops_mongodb_find',
      description:
        '在指定 MongoDB 连接上执行只读 find 查询。只允许结构化 filter / projection / sort，禁止写操作、shell、db.command、$where、$function 与 $accumulator。执行结果会自动写入工作区 MongoDB 结果表，本工具只返回元数据摘要；回复中不要重复查询条件或文档内容。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          database: { type: 'string', description: '数据库名' },
          collection: { type: 'string', description: '集合或视图名' },
          filter: { type: 'object', description: 'MongoDB 过滤条件（JSON 对象）' },
          projection: { type: 'object', description: '字段投影（JSON 对象）' },
          sort: { type: 'object', description: '排序（JSON 对象，如 { "createdAt": -1 }）' },
          limit: { type: 'number', description: '返回条数，默认 200，最大 2000' }
        },
        required: ['connectionId', 'database', 'collection'],
        additionalProperties: false
      },
      handler: mongoFindHandler()
    },
    {
      name: 'ops_mongodb_aggregate',
      description:
        '在指定 MongoDB 连接上执行只读聚合管道。禁止 $out、$merge、$function、$accumulator 等服务端写入或 JavaScript 阶段。执行结果会自动写入工作区 MongoDB 结果表，本工具只返回元数据摘要；回复中不要重复管道或文档内容。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          database: { type: 'string', description: '数据库名' },
          collection: { type: 'string', description: '集合或视图名' },
          pipeline: {
            type: 'array',
            description: '聚合管道数组，例如 [{ "$match": { "status": "ok" } }]',
            items: { type: 'object' }
          },
          limit: { type: 'number', description: '返回条数，默认 200，最大 2000' }
        },
        required: ['connectionId', 'database', 'collection', 'pipeline'],
        additionalProperties: false
      },
      handler: mongoAggregateHandler()
    },
    {
      name: 'ops_explain_query',
      description:
        '对 MySQL / PostgreSQL 的单条 SELECT 执行只读 EXPLAIN，解析访问方式、成本、预估扫描行数与索引建议，并把完整报告显示在工作区 SQL 优化面板。只执行 EXPLAIN，不执行原 SQL，不创建索引；写语句、多语句、EXPLAIN ANALYZE 与 SHOW / DESC 会被拒绝。当前任务有作用域时连接必须在范围内。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          sql: { type: 'string', description: '单条 SELECT 语句' }
        },
        required: ['connectionId', 'sql'],
        additionalProperties: false
      },
      handler: guarded('ops_explain_query', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const sql = requiredString(input, 'sql')
        const report = await explainSql({ connectionId, sql })
        options.publishWorkspace?.({ kind: 'sql_optimization', connectionId, report })
        return summarizeOptimization(report)
      })
    },
    {
      name: 'ops_compare_sql_plans',
      description:
        '对比原始 SELECT 与候选 SELECT 的只读 EXPLAIN 计划，返回成本 / 预估扫描行数变化、更好 / 更差 / 接近的判断与候选建议，并把报告显示在工作区 SQL 优化面板。两条语句都必须是单条 SELECT；只执行 EXPLAIN，不执行 SQL，不创建索引。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          sql: { type: 'string', description: '原始单条 SELECT' },
          candidateSql: { type: 'string', description: '改写后的候选单条 SELECT' }
        },
        required: ['connectionId', 'sql', 'candidateSql'],
        additionalProperties: false
      },
      handler: guarded('ops_compare_sql_plans', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const sql = requiredString(input, 'sql')
        const candidateSql = requiredString(input, 'candidateSql')
        const comparison = await compareSqlPlans({ connectionId, sql, candidateSql })
        options.publishWorkspace?.({
          kind: 'sql_optimization',
          connectionId,
          report: comparison.original,
          compare: comparison
        })
        return {
          displayedIn: 'workspace-sql-optimize',
          note: '原始计划与对比结果已显示在工作区优化面板。回复只给判断与关键变化，不要罗列完整计划或 DDL。',
          verdict: comparison.verdict,
          summary: comparison.summary,
          costDeltaPercent: comparison.costDeltaPercent,
          rowsDeltaPercent: comparison.rowsDeltaPercent,
          original: {
            totalCost: comparison.original.totalCost,
            estimatedScanRows: comparison.original.totalRows,
            warnings: comparison.original.warnings,
            suggestions: comparison.original.suggestions.slice(0, 5)
          },
          candidate: {
            totalCost: comparison.candidate.totalCost,
            estimatedScanRows: comparison.candidate.totalRows,
            warnings: comparison.candidate.warnings,
            suggestions: comparison.candidate.suggestions.slice(0, 5)
          }
        }
      })
    },
    {
      name: 'ops_render_chart',
      description:
        '把 MySQL / PostgreSQL / SQLite 查询结果渲染成工作区图表：bar 柱状图 / line 折线图 / area 面积图 / scatter 散点图 / pie 饼图。用户要求图表、可视化、趋势、占比、对比时使用。指定查询返回的 resultId，或传入 sql 重新执行只读查询。xColumn / yColumn 必须来自结果列，yColumn 需为数值列（aggregation=count 时忽略），空字符串表示按记录数统计。可用 aggregation 选择聚合方式、sort 排序、topN 取前 N 类、seriesColumn 按第二列拆分序列（饼图忽略）。图表会在工作区打开，回复只写 1-2 句结论，不要输出 ASCII 图、SQL 或数据行。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          chartType: {
            type: 'string',
            enum: ['bar', 'line', 'area', 'scatter', 'pie'],
            description: '图表类型：柱状图 / 折线图 / 面积图 / 散点图 / 饼图'
          },
          xColumn: { type: 'string', description: '分类列名（X 轴）' },
          yColumn: {
            type: 'string',
            description: '数值列名（Y 轴）；空字符串表示按记录数统计；aggregation=count 时忽略'
          },
          aggregation: {
            type: 'string',
            enum: ['sum', 'avg', 'max', 'min', 'count'],
            description: '聚合方式，默认 sum；count 统计记录数'
          },
          sort: {
            type: 'string',
            enum: ['none', 'asc', 'desc'],
            description: '分类排序，默认 none（结果出现顺序）'
          },
          topN: { type: 'number', description: '只保留前 N 个分类，0 表示全部，最大 50' },
          seriesColumn: {
            type: 'string',
            description: '可选：按该列拆分多序列（最多 4 条，其余合并为「其他」）；饼图忽略'
          },
          title: { type: 'string', description: '图表标题，可省略' },
          resultId: { type: 'string', description: '指定同一连接的查询结果编号，与 sql 二选一' },
          sql: { type: 'string', description: '重新执行的单条只读 SQL，与 resultId 二选一' }
        },
        required: ['connectionId', 'chartType', 'xColumn', 'yColumn'],
        additionalProperties: false
      },
      handler: guarded('ops_render_chart', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const chartType = requiredString(input, 'chartType')
        if (!CHART_TYPES.includes(chartType as ChartType)) {
          throw new Error('参数 chartType 只能是 bar / line / area / scatter / pie')
        }
        const xColumn = requiredString(input, 'xColumn')
        const yColumn = optionalString(input, 'yColumn') ?? ''
        const aggregationInput = optionalString(input, 'aggregation') ?? 'sum'
        if (!CHART_AGGREGATIONS.includes(aggregationInput as ChartAggregation)) {
          throw new Error('参数 aggregation 只能是 sum / avg / max / min / count')
        }
        const aggregation = aggregationInput as ChartAggregation
        const sortInput = optionalString(input, 'sort') ?? 'none'
        if (!CHART_SORTS.includes(sortInput as ChartSort)) {
          throw new Error('参数 sort 只能是 none / asc / desc')
        }
        const sort = sortInput as ChartSort
        const topNInput = optionalNumber(input, 'topN') ?? 0
        if (!Number.isInteger(topNInput) || topNInput < 0 || topNInput > 50) {
          throw new Error('参数 topN 必须是 0-50 的整数')
        }
        const topN = topNInput
        const seriesInput = (optionalString(input, 'seriesColumn') ?? '').trim()
        const title = (optionalString(input, 'title') ?? '').trim()
        const sql = optionalString(input, 'sql')?.trim()

        let resultId = optionalString(input, 'resultId')?.trim()
        if (!!sql === !!resultId) throw new Error('请提供查询返回的 resultId 或只读 sql，二选一')
        const revision = await targetRevision(connectionId)
        let result: QueryResult
        let usedSql: string
        if (sql) {
          result = await runQuery({ connectionId, sql })
          resultId = artifacts.save(connectionId, revision, sql, result)
          usedSql = sql
        } else {
          const cached = artifacts.read(resultId!, connectionId, revision)
          result = cached.result
          usedSql = cached.sql
        }

        if (result.rows.length === 0) throw new Error('查询结果为空，无法生成图表')
        if (!result.columns.includes(xColumn)) {
          throw new Error(`结果中没有列「${xColumn}」，可用列：${result.columns.join(', ')}`)
        }
        if (yColumn && !result.columns.includes(yColumn)) {
          throw new Error(`结果中没有列「${yColumn}」，可用列：${result.columns.join(', ')}`)
        }
        if (aggregation !== 'count' && yColumn && !hasNumericValue(result, yColumn)) {
          throw new Error(
            `列「${yColumn}」不是数值列；请改用数值列，或把 yColumn 设为空字符串按记录数统计`
          )
        }
        let seriesColumn = ''
        if (seriesInput && chartType !== 'pie') {
          if (!result.columns.includes(seriesInput)) {
            throw new Error(
              `结果中没有序列列「${seriesInput}」，可用列：${result.columns.join(', ')}`
            )
          }
          if (seriesInput === xColumn) {
            throw new Error('参数 seriesColumn 不能与 xColumn 相同')
          }
          if (seriesInput === yColumn) {
            throw new Error('参数 seriesColumn 不能与 yColumn 相同')
          }
          seriesColumn = seriesInput
        }

        const chart: ChartSpec = {
          type: chartType as ChartType,
          xColumn,
          yColumn: aggregation === 'count' ? '' : yColumn,
          title: title || `${aggregation === 'count' ? '记录数' : yColumn || '记录数'} 按 ${xColumn}`,
          aggregation,
          sort,
          topN,
          seriesColumn
        }
        options.publishWorkspace?.({ kind: 'chart', connectionId, sql: usedSql, result, chart })
        const ignoredSeriesColumn = chartType === 'pie' ? seriesInput : ''
        return {
          displayedIn: 'workspace-chart',
          resultId,
          note: ignoredSeriesColumn
            ? `饼图不支持序列分组，已忽略 seriesColumn「${ignoredSeriesColumn}」。回复只需 1-2 句结论。`
            : '图表已显示在工作区。回复只需 1-2 句结论，不要输出 ASCII 图、SQL 或数据行。',
          chart,
          rows: result.rows.length,
          columns: result.columns
        }
      })
    },
    {
      name: 'ops_redis_overview',
      description: '查看 Redis 实例版本、库数量与各库键数量；概览会自动打开在工作区 Redis 面板。',
      inputSchema: {
        type: 'object',
        properties: { connectionId: CONNECTION_ID },
        required: ['connectionId'],
        additionalProperties: false
      },
      handler: guarded('ops_redis_overview', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const overview = await getOverview({ connectionId })
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'redis' })
        return {
          displayedIn: 'workspace-redis',
          note: 'Redis 概览已打开在工作区。回复只需概括版本与键数量，不要罗列全部库明细。',
          version: overview.version,
          totalDatabases: overview.totalDatabases,
          databases: overview.databases
        }
      })
    },
    {
      name: 'ops_redis_scan',
      description:
        '按游标扫描 Redis 键，支持 MATCH 模式与 COUNT；单次最多返回 500 个键。键列表会自动显示在工作区 Redis 面板，本工具只返回计数与少量样例键。不要使用 KEYS。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          db: { type: 'integer', minimum: 0, maximum: 99, description: 'Redis 库索引' },
          cursor: { type: 'string', description: '游标，首次传 0' },
          pattern: { type: 'string', description: '可选 MATCH 模式，如 user:*' },
          count: { type: 'integer', minimum: 1, maximum: 500, description: '可选扫描数量' }
        },
        required: ['connectionId', 'db'],
        additionalProperties: false
      },
      handler: guarded('ops_redis_scan', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const db = requiredDb(input)
        const pattern = optionalString(input, 'pattern')
        const result = await scan({
          connectionId,
          db,
          cursor: optionalString(input, 'cursor') ?? '0',
          pattern,
          count: optionalNumber(input, 'count')
        })
        options.publishWorkspace?.({
          kind: 'open',
          connectionId,
          workspace: 'redis',
          db,
          pattern: pattern ?? ''
        })
        return {
          displayedIn: 'workspace-redis',
          note: '完整键列表已显示在工作区 Redis 面板。回复只需总结数量或少量代表性键，不要罗列全部键。',
          cursor: result.cursor,
          done: result.done,
          returnedKeys: result.keys.length,
          sampleKeys: result.keys.slice(0, PREVIEW_KEYS).map((item) => item.key)
        }
      })
    },
    {
      name: 'ops_redis_inspect',
      description: '查看单个 Redis 键的类型、TTL 与部分内容（单次最多 200 个元素）。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          db: { type: 'integer', minimum: 0, maximum: 99 },
          key: { type: 'string', description: '键名' }
        },
        required: ['connectionId', 'db', 'key'],
        additionalProperties: false
      },
      handler: guarded('ops_redis_inspect', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const db = requiredDb(input)
        const key = requiredString(input, 'key')
        const detail = await inspect({ connectionId, db, key })
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'redis', db })
        return detail
      })
    },
    {
      name: 'ops_redis_command',
      description:
        '执行一条只读 Redis 命令（GET、MGET、HGETALL、SCAN、INFO、LRANGE 等白名单）。写命令、阻塞命令与 KEYS 一律拒绝。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          db: { type: 'integer', minimum: 0, maximum: 99 },
          command: { type: 'string', description: '单条只读命令，例如 GET user:1' }
        },
        required: ['connectionId', 'db', 'command'],
        additionalProperties: false
      },
      handler: guarded('ops_redis_command', async (input) => {
        const connectionId = requiredString(input, 'connectionId')
        const db = requiredDb(input)
        const command = requiredString(input, 'command')
        const parsed = assertReadOnlyRedisCommand(command)
        const result = await runRedisCommand({
          connectionId,
          db,
          command: [parsed.command, ...parsed.args].join(' ')
        })
        options.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'redis', db })
        return result
      })
    },
    {
      name: 'ops_mysql_write',
      description:
        '执行单条 MySQL 写语句（INSERT / UPDATE / DELETE）。UPDATE / DELETE 必须带 WHERE，禁止 DDL 与多语句。执行前会向用户请求审批并展示预估影响行数；用户拒绝、超时或界面不可用时不会执行。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          sql: { type: 'string', description: '单条 INSERT / UPDATE / DELETE 语句，UPDATE/DELETE 必须带 WHERE' }
        },
        required: ['connectionId', 'sql'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_mysql_write', async (input, markApproval) => {
        const connectionId = requiredString(input, 'connectionId')
        const sql = requiredString(input, 'sql')
        const preview = await inspectMysqlWrite({ connectionId, sql })
        const planHash = computeChangePlanHash({
          tool: 'ops_mysql_write',
          connectionId,
          fullTargetRevision: options.scopeRevision?.(connectionId) ?? '',
          normalizedParams: redactParamsForHash(input),
          observedBaselineDigest: sha256Hex([connectionId, preview.estimatedRows]),
          expectedStateDigest: sha256Hex(preview.statement),
          domainPlanHash: null
        })
        const summary = buildToolPreviewSummary({
          tool: 'ops_mysql_write',
          planHash,
          connectionId,
          resourceType: 'database_sql',
          resourceId: 'MySQL',
          intentSummary: `执行 MySQL ${preview.kind.toUpperCase()}（预估影响 ${preview.estimatedRows ?? '未知'} 行）`,
          changes: [`单条 MySQL ${preview.kind.toUpperCase()} 语句，EXPLAIN 预估影响 ${preview.estimatedRows ?? '未知'} 行`],
          diffs: [{ kind: 'sql', target: 'MySQL', operation: preview.kind === 'delete' ? 'delete' : preview.kind === 'insert' ? 'create' : 'update', contentPreview: preview.statement, truncated: false, untrusted: true }],
          rollbackSummary: 'SQL 写操作不自动回滚，请确认备份或补偿语句'
        })

        const approved = await options.requestApproval({
          title: `执行 MySQL ${preview.kind.toUpperCase()}（预估影响 ${preview.estimatedRows ?? '未知'} 行）`,
          kind: 'edit',
          connectionId,
          planHash,
          preview: summary,
          detail: preview.statement
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝执行写操作，已取消')

        return executeMysqlWrite({ connectionId, sql })
      })
    },
    {
      name: 'ops_postgres_write',
      description:
        '执行单条 PostgreSQL 写语句（INSERT / UPDATE / DELETE）。UPDATE / DELETE 必须带 WHERE，禁止 DDL 与多语句。执行前会向用户请求审批并展示预估影响行数；用户拒绝、超时或界面不可用时不会执行。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          sql: {
            type: 'string',
            description: '单条 INSERT / UPDATE / DELETE 语句，UPDATE/DELETE 必须带 WHERE'
          }
        },
        required: ['connectionId', 'sql'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_postgres_write', async (input, markApproval) => {
        const connectionId = requiredString(input, 'connectionId')
        const sql = requiredString(input, 'sql')
        const preview = await inspectPostgresWrite({ connectionId, sql })
        const planHash = computeChangePlanHash({
          tool: 'ops_postgres_write',
          connectionId,
          fullTargetRevision: options.scopeRevision?.(connectionId) ?? '',
          normalizedParams: redactParamsForHash(input),
          observedBaselineDigest: sha256Hex([connectionId, preview.estimatedRows]),
          expectedStateDigest: sha256Hex(preview.statement),
          domainPlanHash: null
        })
        const summary = buildToolPreviewSummary({
          tool: 'ops_postgres_write',
          planHash,
          connectionId,
          resourceType: 'database_sql',
          resourceId: 'PostgreSQL',
          intentSummary: `执行 PostgreSQL ${preview.kind.toUpperCase()}（预估影响 ${preview.estimatedRows ?? '未知'} 行）`,
          changes: [`单条 PostgreSQL ${preview.kind.toUpperCase()} 语句，EXPLAIN 预估影响 ${preview.estimatedRows ?? '未知'} 行`],
          diffs: [{ kind: 'sql', target: 'PostgreSQL', operation: preview.kind === 'delete' ? 'delete' : preview.kind === 'insert' ? 'create' : 'update', contentPreview: preview.statement, truncated: false, untrusted: true }],
          rollbackSummary: 'SQL 写操作不自动回滚，请确认备份或补偿语句'
        })

        const approved = await options.requestApproval({
          title: `执行 PostgreSQL ${preview.kind.toUpperCase()}（预估影响 ${preview.estimatedRows ?? '未知'} 行）`,
          kind: 'edit',
          connectionId,
          planHash,
          preview: summary,
          detail: preview.statement
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝执行写操作，已取消')

        return executePostgresWrite({ connectionId, sql })
      })
    },
    {
      name: 'ops_redis_write',
      description:
        '执行一条 Redis 写命令（SET / DEL / HSET / EXPIRE 等白名单）。FLUSHALL、CONFIG、EVAL、KEYS 等永久禁用。执行前会向用户请求审批并展示命令与涉及键；用户拒绝、超时或界面不可用时不会执行。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          db: { type: 'integer', minimum: 0, maximum: 99, description: 'Redis 库索引' },
          command: { type: 'string', description: '单条写命令，例如 SET user:1 alice' }
        },
        required: ['connectionId', 'db', 'command'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_redis_write', async (input, markApproval) => {
        const connectionId = requiredString(input, 'connectionId')
        const db = requiredDb(input)
        const command = requiredString(input, 'command')
        const preview = await inspectRedisWrite({ connectionId, db, command })
        const cmdVerb = preview.command.trim().split(/\s+/)[0]?.toUpperCase() ?? ''
        // Q6：一期保守，仅 Redis DEL 键均不存在时精确 noop 短路
        if (cmdVerb === 'DEL' && preview.keys.length > 0 && preview.keys.length <= 20) {
          try {
            const existsRes = await runRedisCommand({
              connectionId,
              db,
              command: ['EXISTS', ...preview.keys].join(' ')
            })
            const count = Number(String(existsRes.rows[0] ?? '').trim())
            if (Number.isInteger(count) && count === 0) {
              const hash = sha256Hex(['ops_redis_write', connectionId, db, preview.command, 'absent'])
              return {
                status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true,
                tool: 'ops_redis_write', connectionId, target: `db${db}`,
                evidenceRef: `redis:${hash.slice(0, 16)}`, planHash: hash, previewHash: hash,
                message: `目标键（${preview.keys.join(', ')}）在 db${db} 均不存在，本次未执行 DEL。`,
                idempotency: { checked: true, alreadySatisfied: true, confidence: 'exact', reason: '目标键均不存在，无需删除', evidenceRef: `redis:${hash.slice(0, 16)}` }
              }
            }
          } catch {
            // 探查失败时严禁误判 noop，继续走审批流程
          }
        }
        const planHash = computeChangePlanHash({
          tool: 'ops_redis_write',
          connectionId,
          fullTargetRevision: options.scopeRevision?.(connectionId) ?? '',
          normalizedParams: redactParamsForHash(input),
          observedBaselineDigest: sha256Hex([connectionId, db, preview.keys]),
          expectedStateDigest: sha256Hex([db, preview.command]),
          domainPlanHash: null
        })
        const summary = buildToolPreviewSummary({
          tool: 'ops_redis_write',
          planHash,
          connectionId,
          resourceType: 'redis_key',
          resourceId: `db${db} · ${preview.keys.slice(0, 5).join(', ') || cmdVerb}`,
          intentSummary: `在 Redis db${db} 执行 ${cmdVerb}`,
          changes: [`命令：${cmdVerb}，涉及键：${preview.keys.join(', ') || '无'}`],
          diffs: [{ kind: 'redis', target: `db${db}`, operation: cmdVerb === 'DEL' ? 'delete' : 'update', contentPreview: preview.command, truncated: false, untrusted: true }],
          rollbackSummary: 'Redis 写命令覆盖/删除后不可自动恢复'
        })

        const approved = await options.requestApproval({
          title: `执行 Redis ${preview.command}`,
          kind: 'edit',
          connectionId,
          planHash,
          preview: summary,
          detail:
            preview.keys.length > 0
              ? `${preview.command}\n涉及键：${preview.keys.join(', ')}`
              : preview.command
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝执行写操作，已取消')

        return executeRedisWriteCommand({ connectionId, db, command })
      })
    },
  ]
}
