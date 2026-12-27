import { parseAllDocuments } from 'yaml'
import { isBatchAdvice, sentenceTarget } from '../dialogue'

const revisionHeading = /^#{1,6}\s*(?:修订说明|修订诊断|修改说明|重写说明)(?:[（(]诊断[）)])?\s*$/m

/** Drop only an explicitly delimited editorial preface, before running the usual checks. */
export function finalDraft(raw: string): string {
  const text = raw.trim()
  if (text.search(revisionHeading) !== 0) return raw
  const heading = /^(#{1,6})\s*(?:完整修订版|最终答复|最终正文|修订后正文)(?:[：:]\s*([^\n]+))?\s*$/m.exec(text)
  if (!heading || /^(?:\s{0,3})(?:`{3}|~~~)/m.test(text.slice(0,heading.index))) return raw
  const title = heading[2]?.trim()
  return (title ? heading[1] + ' ' + title + '\n\n' : '') + text.slice(heading.index + heading[0].length).trim()
}

/** Only parse data. Do not resolve tags, execute code or read model-supplied paths. */
export function configFailure(kind: string, text: string): string | undefined {
  if (Buffer.byteLength(text) > 65536) return '配置超过 64 KiB，无法完成预检'
  try {
    if (kind === 'json') JSON.parse(text)
    else {
      const docs = parseAllDocuments(text,{prettyErrors:false,strict:true,uniqueKeys:true})
      if (!docs.length || docs.some(doc => doc.errors.length || doc.warnings.length)) {
        return 'YAML 配置语法或标签无法通过预检'
      }
    }
  } catch {
    return kind === 'json' ? 'JSON 配置语法未通过预检' : 'YAML 配置语法未通过预检'
  }
}

export function deliveryFailures(goal: string, body: string): string[] {
  const failures: string[] = []
  if (revisionHeading.test(body) && !/修订说明|修改说明|修订记录|修改记录/.test(goal))
    failures.push('只输出答复正文，去掉内部改稿记录')
  const sentences = sentenceTarget(goal)
  if (sentences) {
    const prose = body.trim().replace(/`[^`\n]+`/g,'代码')
    const ends = prose.match(/[。！？!?]+|\.(?=\s|$)/g)
    if (ends?.length !== sentences || !/[。！？!?.]$/.test(prose) || /^\s*(?:#|[-*] |\d+[.、)])/m.test(prose))
      failures.push('只用 ' + sentences + ' 句完整短句作答，每句约 30 字，不带列表、前言和补充段落')
  }
  if (isBatchAdvice(goal) && (!body.trim() || /(?:你选择(?:上面)?|如下|下面|然后|接下来|例如|包括|[，、：,:])\s*$/.test(body) ||
      (body.match(/^\s*`{3}/gm)?.length ?? 0) % 2))
    failures.push('补全批量处置建议，保留成功项，只处理失败项并复验')
  if (/配置|生成.*(?:json|ya?ml)|编写.*(?:json|ya?ml)/i.test(goal) && !/错误示例|反例|分析错误/.test(goal)) {
    for (const block of body.matchAll(/^ *\x60{3}(json|ya?ml)\s*\n([\s\S]*?)^ *\x60{3}\s*$/gim)) {
      const reason = configFailure(block[1].toLowerCase(), block[2])
      if (reason) failures.push(reason)
    }
    if ((body.match(/^ *\x60{3}/gm)?.length ?? 0) % 2) failures.push('配置代码块未闭合')
  }
  if (/手册|步骤/.test(goal) && !/只.*第.{1,3}步|只.*入口|只.*命令/.test(goal) &&
      /按步骤|分步|逐步/.test(goal) && !/^\s*(?:#{1,6}\s*)?(?:\*\*)?(?:2[.、)]|第二步|步骤\s*2|②)/m.test(body) &&
      !/缺少|无法确定|请确认|请提供/.test(body)) failures.push('操作步骤不完整，补充后续操作及成功判断')
  if (/手册|操作步骤/.test(goal) && /按步骤|分步|逐步|操作步骤/.test(goal) && !/先问|先确认|先澄清/.test(goal)) {
    const numbered = body.split('\n').filter(line => /^\s*(?:#{1,6}\s*)?(?:\*\*)?(?:\d+[.、)]|第[一二三四五六七八九十]+步|步骤\s*\d+|[①-⑩])/.test(line))
    if (/请(?:先)?(?:补充|提供|明确)|需要先确认/.test(body) && numbered.length &&
        !numbered.some(line => /执行|打开|登录|进入|运行|查看|对照|核对|记录|检查(?:并|服务|系统)|验证(?:结果|服务)|收集|采集/.test(line))) {
      failures.push('只列出了待补充问题，请直接给出通用操作步骤、预期结果和停止条件')
    }
  }
  if (/报告|方案|文档|手册|初稿/.test(goal)) {
    const headings = new Set(Array.from(body.matchAll(/^#{1,6}\s+(.+)$/gm),m =>
      m[1].trim().toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu,'').replace(/\s+/g,'-')))
    for (const match of body.matchAll(/\[[^\]\n]+\]\(([^)\s]+)\)/g)) {
      const ref = match[1]
      if (ref.startsWith('#') && ref.length > 1 && !headings.has(ref.slice(1).toLowerCase())) failures.push('文内链接找不到对应标题')
      if (/^https?:/i.test(ref)) {
        try {
          const url = new URL(ref)
          if (url.username || url.password || /(?:^|\.)(?:invalid|example|localhost)$|(?:^|\.)example\.(?:com|org|net)$/i.test(url.hostname)) failures.push('引用包含凭据或占位地址')
        } catch { failures.push('引用地址格式无效') }
      }
    }
    if (/https?:\/\//i.test(body) && /(?:已核实|已验证|均可访问|全部可用|已确认可访问)/.test(body) && /链接|引用/.test(body))
      failures.push('没有外部链接可达性回执，须标明未验证')
  }
  return [...new Set(failures)]
}

export function fileReceipt(tool: string, result: unknown): string | undefined {
  if (!['ops_file_apply','ops_sftp_write','ops_file_restore'].includes(tool)) return
  const data = result as { status?:string, verified?:boolean, result?: {after?:unknown,verified?:boolean} } | null
  const hash = data?.result?.after
  if (data?.status === 'succeeded' && data.verified && data.result?.verified &&
      typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)) return 'sha256:' + hash
}
