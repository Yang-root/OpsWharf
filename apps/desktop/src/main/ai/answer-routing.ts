import { hostPercent, nonnegative } from '../../shared/host-metrics'

/** Only narrow, self-contained questions can take a shortcut. All other turns use the normal task rules. */
export function isConceptQuestion(text: string): boolean {
  const question = text.trim()
  return question.length <= 90 && /为什么|为何|什么原因|怎么回事|原理是什么/.test(question) &&
    !/哪台|哪些|我家|咱们|这几台|该服务器|刚刚|线上|报错|我的|我这|这台|这个|这次|我刚|为什么不|怎么解决|怎么处理|修复|历史|具体|对照|分别|还有|以及|刚才|当前|最近|帮我|帮忙|检查|排查|诊断|看下|查一下|日志里|请查|之后|昨天|现场|生产环境|测试环境|第.{1,3}步|表格|详细|展开|对比|步骤|报告|命令|[，,；;\n]/.test(question)
}

export function imageBuildQuestion(text: string): string | undefined {
  const match = text.trim().match(/^(?:在|再|请|帮我|我想|想要|给我|需要|正在|麻烦|现在|要|\s)*(?:构建|打包|制作|做|build)\s*(?:一下|一个|个|一份)?\s*([a-z0-9._-]{1,48})?\s*(?:的)?镜像[吧。！？?！]*$/i)
  if (!match) return
  const name = match[1] ? match[1] + ' ' : ''
  if (/^(?:请|帮我|麻烦|给我|现在)/.test(text.trim())) {
    return '准备在哪台主机构建 ' + name + '镜像？请提供构建目录和 Dockerfile 路径。'
  }
  return '你想看构建 ' + name + '镜像的步骤，还是要实际构建？如果要构建，请说明目标主机、构建目录和 Dockerfile 路径。'
}

export function isMemorySnapshot(text: string): boolean {
  return /^(?:请|帮我|看一下|看看|查一下|查询|查看|下|现在|当前|这台|主机|服务器|系统|的|\s)*内存(?:使用|占用|用|已用|还剩|剩余|可用|情况|率|量|有|是|多少|多大|了|呢|还|一下|[?？。！\s])*$/u.test(text.trim())
}

function memorySize(bytes: number): string {
  const mib = bytes / 1048576
  return mib >= 4096 ? (mib/1024).toFixed(1) + ' GiB' : mib > 0 && mib < 1 ? '<1 MiB' : Math.round(mib) + ' MiB'
}

export function memoryAnswer(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return
  const data = raw as Record<string,unknown>
  const used = nonnegative(data.memoryUsed)
  const total = nonnegative(data.memoryTotal)
  const available = nonnegative(data.memoryAvailable)
  const percent = hostPercent(used,total)
  if (used === null || !total || percent === null || data.ok === false) return
  const suffix = available !== null && available <= total ? '，可用 ' + memorySize(available) : ''
  return '内存已用 **' + memorySize(used) + ' / ' + memorySize(total) + '（' + percent.toFixed(1) + '%）**' + suffix + '。'
}

/** Keep a short complete explanation. Never cut code, safety caveats or explicit requests for detail. */
export function conciseExplanation(body: string, question = ''): string {
  const answer = body.trim().replace(/^(?:\*\*)?(?:先说结论|结论先说|结论先行|一句话结论|结论)(?:\*\*)?[：:]\s*(?:\*\*)?/, '')
  const first = answer.split(/\n\s*\n/)[0].replace(/([。！？])[^。！？]{0,24}[：:]$/, '$1')
  if (/```|~~~|危险|请勿|不可逆|数据丢失/.test(answer)) return answer
  // Docker Engine reference https://docs.docker.com/engine/containers/start-containers-automatically/
  // Do not apply the Engine fallback to an incident, a named policy, or an orchestrator.
  if (/^(?:为什么|为何)?\s*docker\s*容器(?:为什么|为何)?(?:会|总是|反复|一直)*自动重启[?？。]*$/i.test(question.trim()) &&
      (first.length > 200 || !/重启策略|restart\b/i.test(first) || !/退出|停止/.test(first) || /磁盘空间|挂载.*自动重启/.test(first))) {
    return '容器的主进程退出后，Docker 可能会按重启策略把它重新拉起。例如 `on-failure` 会在退出码非零时重试。想知道它为什么退出，可以先看退出码和重启前的日志。'
  }
  const caution = /危险|数据丢失|不可逆|请勿|不要|禁止|备份|不能确认|无法确认|不能确定|不足以|风险|停机|例外|仅当|不建议/
  if (caution.test(answer) || /```|~~~/.test(answer)) return answer
  // Keep complete sentences when a model compresses a long tutorial into one paragraph.
  if (first.length > 180 && !/[|#]/.test(first)) {
    const sentences = first.match(/[^。！？]+[。！？]/g) ?? []
    const lead = sentences.slice(0, 2).join('')
    if (lead.length >= 30 && lead.length <= 180 && !/如下|以下|首先|例如[：:]/.test(lead)) return lead
  }
  if (first.length < 12 || first.length > 260 || !/[。！？.!?](?:\*\*)?$/.test(first) ||
      /[|]|^#|~~~/.test(first) || /危险|数据丢失|不可逆|请勿|禁止|不能确认|无法确认|不能确定|不足以/.test(answer.slice(first.length))) return answer
  return first
}
