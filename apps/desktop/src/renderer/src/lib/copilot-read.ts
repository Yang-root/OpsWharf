import { isCatalogGoal, isCatalogSql, wantsQueryResult } from '../../../shared/copilot-query'
import { isExplainIntent, isReadOnlySuggestion } from './sql-suggestion'

export function isQueryComplaint(text: string): boolean {
  return /^(?:这次|上次|刚才|这个|上面|上一条|的|SQL|执行|查询|结果|数据|\s)*(?:有误|错了?|错误|报错|不对|不正确|有问题)[了啊吧?？。！!\s]*$/i.test(text)
}

/** When the goal is business data, a catalog response is intermediate evidence only. */
export function isSchemaProbe(goal: string, sql: string): boolean {
  return !isCatalogGoal(goal) && isCatalogSql(sql)
}

export function repairableSqlError(error: string): boolean {
  return !/permission|denied|timeout|超时|权限|断线|取消|连接失败|只读|禁止/i.test(error) &&
    /unknown column|ambiguous column|column .*?(?:does not exist|is ambiguous)|no such column|syntax error|sql syntax|未知列|字段.*不存在|语法错误/i.test(error)
}

/** Auto repair is deliberately narrower than a user-reviewed query edit. */
function keepsQueryScope(original: string, revised: string, error: string): boolean {
  // A known bad column may change, but the remaining tokens, including all filters, must match.
  const unknown = error.match(/(?:unknown column|no such column:|column)\s+['"]?([\w.]+)['"]?(?:\s|$)/i)?.[1].split('.').pop()?.toLowerCase()
  const tokens = (sql: string) => sql.trim().replace(/;$/,'').match(/'(?:''|[^'])*'|"[^"]*"|\x60[^\x60]*\x60|\w+|[^\s]/gu) ?? []
  const before = tokens(original), after = tokens(revised)
  if (before.length !== after.length || /--|\/\*|#/.test(revised)) return false
  let replacement: string | undefined
  return before.every((token,i) => {
    if (token === after[i]) return true
    if (token.replace(/["\x60]/g,'').toLowerCase() !== unknown || before[i-1] !== '.' ||
        !/^(?:\w+|"\w+"|\x60\w+\x60)$/.test(after[i])) return false
    replacement ??= after[i]
    return replacement === after[i]
  })
}

/** Allow straightforward equijoins only when the original metadata names both ends. */
export function verifiedJoin(sql: string, evidence: readonly string[]): boolean {
  const text = sql.replace(/'(?:''|[^'])*'/g,'?').replace(/["\x60]/g,'')
  if (/\bfrom\s+[\w.]+(?:\s+(?:as\s+)?\w+)?\s*,/i.test(text) || (text.match(/\bfrom\b/gi) ?? []).length > 1) return false
  if (!/\bjoin\b/i.test(text)) return true
  if (/--|\/\*|#|\b(?:using|union|cross|natural|or)\b/i.test(text) || (text.match(/\bfrom\b/gi) ?? []).length !== 1) return false
  const aliases = new Map<string,string>()
  for (const match of text.matchAll(/\b(?:from|join)\s+(\w+)(?:\s+(?:as\s+)?(?!(?:left|right|inner|outer|full|join|on)\b)(\w+))?/gi)) {
    aliases.set(match[2] || match[1], match[1])
  }
  const joins = [...text.matchAll(/\bjoin\s+(\w+)(?:\s+(?:as\s+)?(\w+))?\s+on\s+(\w+)\.(\w+)\s*=\s*(\w+)\.(\w+)(?=\s+(?:where|order|group|limit|left|right|inner|join|having)\b|\s*;?\s*$)/gi)]
  return joins.length === text.match(/\bjoin\b/gi)?.length && joins.every(m => {
    const a = aliases.get(m[3]), b = aliases.get(m[5])
    if (!a || !b || (a !== m[1] && b !== m[1])) return false
    const left = a + '.' + m[4], right = b + '.' + m[6]
    return evidence.includes(left+'='+right) || evidence.includes(right+'='+left)
  })
}

function dropsNamedCompany(goal: string, sql: string): boolean {
  if (isCatalogGoal(goal)) return false
  const name = goal.match(/(?:^|[，,：:\s])(?:请|帮我|麻烦|查询|查一下|查下|查看|统计|列出|找出|一下|关于|下|的|\s)*([\u4e00-\u9fa5a-zA-Z0-9]{2,50}公司)/)?.[1]
  if (!name || /^(?:这个|这家|那家|所有|全部|各个|每个|不同|哪些|每家|多家|各家)公司$/.test(name)) return false
  const filter = sql.split(/\bwhere\b/i)[1]?.split(/\b(?:group|order|limit)\b/i)[0] ?? ''
  return !filter.match(/\b\w+["\x60]?\s*(?:=|\blike\b)\s*'([^']+)'/gi)?.some(term => term.endsWith("'" + name + "'")) || /\b(?:or|not|union|except|intersect)\b|--|\/\*|#|;\s*\S/i.test(sql)
}

export class CopilotReadTurn {
  private readonly seen = new Set<string>()
  private failedQuery?: { sql: string, error: string }
  private fixes = 0
  private probes = 0
  pending = false
  draft = ''
  relations: string[] = []
  needsRelation = false
  get needsReceipt() { return wantsQueryResult(this.goal) && !isExplainIntent(this.goal) }
  get continuing() { return this.probes + this.fixes > 0 }
  private missingSql = false
  canRequestSql() {
    if (this.attachments || this.missingSql || this.probes + this.fixes >= 2) return false
    this.missingSql = true
    this.probes++
    return true
  }
  constructor(readonly messageId: string, readonly sessionId: string, readonly goal: string,
    readonly connectionId: string, readonly revision: string, readonly tabId: string | null,
    public editor: string, readonly attachments: boolean) {}

  next(sql: string): 'suggest' | 'schema' | 'execute' | 'stop' {
    if ((!this.needsReceipt && !isCatalogGoal(this.goal)) || isExplainIntent(this.goal) || isQueryComplaint(this.goal) || !isReadOnlySuggestion(sql)) return 'suggest'
    const key = sql.trim().replace(/;$/,'').replace(/\s+/g,' ').toLowerCase()
    if (this.seen.has(key)) return 'stop'
    this.seen.add(key)
    if (isSchemaProbe(this.goal,sql)) {
      if (this.attachments || this.probes >= 2 || this.probes + this.fixes >= 2) return 'stop'
      this.probes++
      return 'schema'
    }
    if (dropsNamedCompany(this.goal, sql) || (this.failedQuery && !keepsQueryScope(this.failedQuery.sql,sql,this.failedQuery.error))) {
      return 'suggest'
    }
    if (!verifiedJoin(sql,this.relations)) {
      this.needsRelation = true
      return 'suggest'
    }
    if (this.continuing && !/^\s*(?:select|with)\b/i.test(sql)) return 'suggest'
    return 'execute'
  }

  get checkedSchema() { return this.probes > 0 }
  get repaired() { return this.fixes > 0 }

  repair(error: string, sql: string): boolean {
    if (this.attachments || this.fixes || this.probes >= 2 || !repairableSqlError(error)) return false
    this.failedQuery = {sql,error}
    this.fixes++
    return true
  }
}
