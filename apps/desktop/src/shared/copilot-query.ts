/** A request for actual rows needs a workspace receipt before showing a result. */
export function wantsQueryResult(text: string): boolean {
  return /查(?:询|看|一下|下)|执行查询|运行查询|\b(?:show|list|find|fetch|query|count|select)\b|搜[索一下]|列出|统计|明细|名单|订单|多少(?:行|个|条|笔)|报表|排行|汇总|拉取|找出|展示/i.test(text) &&
    !/为什么|原理|教程|示例|说明|语法|怎么|如何|含义|区别|解释|优化|只写|只给|不执行|报错|有误|查询错误/.test(text)
}

export function isCatalogGoal(text: string): boolean {
  return /表结构|元数据|哪些表|有哪些列|查看字段|列出字段|字段列表|所有字段|表字段|字段信息|索引|列名|show\s|describe\s|information_schema/i.test(text)
}

export function isCatalogSql(sql: string): boolean {
  const clean = sql.replace(/^\s*(?:(?:--|#)[^\n]*\n|\/\*[\s\S]*?\*\/)\s*/g,'').replace(/["\x60]/g,'')
  return /^\s*(?:show\s+(?:full\s+)?(?:columns|fields|tables|create\s+table)|desc(?:ribe)?\s)/i.test(clean)
    || /\b(?:information_schema\s*\.\s*(?:columns|tables)|pg_catalog\s*\.\s*pg_attribute|pragma_table_info)\b/i.test(clean)
}

/** A standalone count draft needs no field guesses, connection or model round trip. */
export function countOnlyDraft(goal: string): string | undefined {
  const table = goal.trim().match(/^(?:请)?(?:只写|只给|仅给|仅生成)\s*SQL[，,：:\s]+(?:统计|查询|计算)\s*\x60?([a-z_][a-z_0-9]{0,62})\x60?\s*表(?:的)?(?:行数|总行数|记录总数|总条数)[。.？?]?$/i)?.[1]
  if (table && !/^(?:table|select|order|group|where|from|limit|user|index|key|by|join|union|values|check|primary|distinct|into)$/i.test(table))
    return 'SELECT COUNT(*) AS total FROM ' + table + ';'
}
