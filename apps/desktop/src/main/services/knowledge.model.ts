import type {
  Environment,
  KnowledgeApplicability,
  KnowledgeCitation,
  KnowledgeConflict,
  KnowledgeDocument,
  KnowledgeDocumentStatus,
  KnowledgeDocumentSummary,
  KnowledgeLibrary,
  KnowledgeLibraryQueryInput,
  KnowledgeMetadataInput,
  KnowledgeSearchHit,
  KnowledgeSearchInput,
  KnowledgeSearchResult,
  KnowledgeSearchStats,
  KnowledgeSection,
  KnowledgeSourceState,
  PostmortemKnowledgeEntry
} from '../../shared/api'

export const KNOWLEDGE_MAX_DOCUMENTS = 100
export const KNOWLEDGE_MAX_SECTIONS = 300
export const KNOWLEDGE_MAX_SECTION_CHARS = 20_000
export const KNOWLEDGE_MAX_QUERY_CHARS = 200
export const KNOWLEDGE_MAX_TERMS = 24
export const KNOWLEDGE_MAX_CITATIONS = 3
export const KNOWLEDGE_MAX_RESULTS = 20
export const KNOWLEDGE_DEFAULT_RESULTS = 10
export const KNOWLEDGE_MAX_CONDITIONS = 10
export const KNOWLEDGE_MAX_CONNECTIONS = 20
export const KNOWLEDGE_SNIPPET_CHARS = 220
export const KNOWLEDGE_MAX_MARKDOWN_BYTES = 512 * 1024

const ENV_LABEL: Record<Environment, string> = {
  prod: '生产',
  test: '测试',
  local: '本地'
}

const ENV_ALIASES: Record<string, Environment | null> = {
  prod: 'prod',
  生产: 'prod',
  生产环境: 'prod',
  test: 'test',
  测试: 'test',
  测试环境: 'test',
  local: 'local',
  本地: 'local',
  本地环境: 'local',
  all: null,
  全部: null,
  通用: null,
  不限: null
}

const STATUS_ALIASES: Record<string, 'active' | 'expired'> = {
  active: 'active',
  有效: 'active',
  expired: 'expired',
  过期: 'expired',
  失效: 'expired'
}

const FRONTMATTER_KEYS: Record<string, string> = {
  title: 'title',
  标题: 'title',
  version: 'version',
  版本: 'version',
  env: 'env',
  environment: 'env',
  环境: 'env',
  project: 'project',
  system: 'project',
  项目: 'project',
  系统: 'project',
  connection: 'connections',
  connections: 'connections',
  连接: 'connections',
  condition: 'conditions',
  conditions: 'conditions',
  applicableconditions: 'conditions',
  适用条件: 'conditions',
  maintainer: 'maintainer',
  owner: 'maintainer',
  维护人: 'maintainer',
  负责人: 'maintainer',
  status: 'status',
  状态: 'status',
  expiresat: 'expiresAt',
  expires: 'expiresAt',
  有效期: 'expiresAt',
  过期时间: 'expiresAt'
}

export interface MarkdownMetadata {
  title: string
  version: string
  env: Environment | null
  project: string
  connectionNames: string[]
  applicableConditions: string[]
  maintainer: string
  status: 'active' | 'expired'
  expiresAt: string | null
}

export interface ParsedMarkdownKnowledge {
  metadata: MarkdownMetadata
  sections: KnowledgeSection[]
  warnings: string[]
}

export interface NormalizedKnowledgeSearchInput {
  query: string
  env: Environment | null
  connectionId: string | null
  project: string | null
  version: string | null
  condition: string | null
  includeHistory: boolean
  limit: number
}

export interface KnowledgeConnectionRef {
  id: string
  name: string
}

export interface ConnectionBindings {
  connectionIds: string[]
  connectionNames: string[]
  unresolved: string[]
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function clip(value: string, limit: number): string {
  const text = collapse(value)
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function uniqueTexts(values: readonly string[], max: number, eachMax = 120): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const raw of values) {
    if (typeof raw !== 'string') continue
    const value = raw.trim()
    if (!value) continue
    if (value.length > eachMax) throw new Error(`文本条目不能超过 ${eachMax} 个字符`)
    if (seen.has(value)) continue
    seen.add(value)
    result.push(value)
    if (result.length >= max) break
  }
  return result
}

/** frontmatter 的逗号/顿号/分号分隔列表；换行也可作为分隔。 */
function splitList(value: string): string[] {
  return value
    .split(/[,，、;；\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function parseFrontmatter(content: string): {
  fields: Map<string, string>
  body: string
  warnings: string[]
} {
  const fields = new Map<string, string>()
  const warnings: string[] = []
  const normalized = content.replace(/^\uFEFF/, '')
  const lines = normalized.split(/\r?\n/)
  if (lines.length === 0 || lines[0].trim() !== '---') {
    return { fields, body: normalized, warnings }
  }

  let end = -1
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      end = index
      break
    }
  }
  if (end < 0) {
    warnings.push('frontmatter 缺少结束分隔线，已按正文处理。')
    return { fields, body: normalized, warnings }
  }

  for (const line of lines.slice(1, end)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = trimmed.match(/^([^:：]+)[:：](.*)$/)
    if (!match) {
      warnings.push(`忽略无法识别的 frontmatter 行：${clip(trimmed, 40)}`)
      continue
    }
    const key = ownValue(FRONTMATTER_KEYS, match[1].trim().toLowerCase())
    if (!key) continue
    const value = match[2].trim().replace(/^["']|["']$/g, '')
    if (fields.has(key)) continue
    fields.set(key, value)
  }

  return { fields, body: lines.slice(end + 1).join('\n'), warnings }
}

function ownValue<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined
}

function parseEnv(value: string, warnings: string[]): Environment | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const key = trimmed.toLowerCase()
  if (Object.prototype.hasOwnProperty.call(ENV_ALIASES, key)) return ENV_ALIASES[key]
  warnings.push(`环境值「${clip(trimmed, 20)}」无法识别，按不限定处理。`)
  return null
}

function parseStatus(value: string, warnings: string[]): 'active' | 'expired' {
  const trimmed = value.trim()
  if (!trimmed) return 'active'
  const key = trimmed.toLowerCase()
  const matched = ownValue(STATUS_ALIASES, key)
  if (matched !== undefined) return matched
  warnings.push(`状态值「${clip(trimmed, 20)}」无法识别，按有效处理。`)
  return 'active'
}

/** 仅日期按当天结束处理，避免白天被误判过期；同时拒绝 2027-02-30 这类滚动日期。 */
export function parseKnowledgeDate(
  value: string,
  strict: boolean
): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  const isoPrefix = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/)
  const parts = dateOnly ?? isoPrefix
  if (parts) {
    const year = Number(parts[1])
    const month = Number(parts[2])
    const day = Number(parts[3])
    const check = new Date(Date.UTC(year, month - 1, day))
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      if (strict) throw new Error('有效期格式无效，请使用 YYYY-MM-DD 或 ISO 时间')
      return null
    }
  }
  const candidate = dateOnly ? `${trimmed}T23:59:59.999Z` : trimmed
  const timestamp = Date.parse(candidate)
  if (!Number.isFinite(timestamp)) {
    if (strict) throw new Error('有效期格式无效，请使用 YYYY-MM-DD 或 ISO 时间')
    return null
  }
  return new Date(timestamp).toISOString()
}

export function parseMarkdownSections(body: string): {
  sections: KnowledgeSection[]
  warnings: string[]
} {
  const warnings: string[] = []
  const lines = body.split(/\r?\n/)
  const stack: { level: number; text: string }[] = []
  const sections: KnowledgeSection[] = []
  let current: { heading: string; level: number; lines: string[] } | null = null
  let preamble: string[] = []
  let fence: string | null = null
  let truncated = false
  let contentTruncated = false

  const appendLine = (line: string): void => {
    if (current) current.lines.push(line)
    else preamble.push(line)
  }

  const flush = (): void => {
    if (!current) return
    const content = current.lines.join('\n').trim()
    if (content) {
      if (sections.length >= KNOWLEDGE_MAX_SECTIONS) {
        truncated = true
        return
      }
      const limited =
        content.length > KNOWLEDGE_MAX_SECTION_CHARS
          ? content.slice(0, KNOWLEDGE_MAX_SECTION_CHARS)
          : content
      if (limited !== content) contentTruncated = true
      sections.push({
        id: `s${sections.length + 1}`,
        level: current.level,
        heading: current.heading,
        content: limited
      })
    }
    current = null
  }

  for (const line of lines) {
    // 代码块内的 # 注释不是 Markdown 标题，避免把 shell 片段拆成章节。
    const fenceMarker = line.match(/^\s*(`{3,}|~{3,})/)
    if (fenceMarker) {
      const marker = fenceMarker[1][0]
      if (fence === null) fence = marker
      else if (fence === marker) fence = null
      appendLine(line)
      continue
    }
    if (fence !== null) {
      appendLine(line)
      continue
    }

    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      if (!current && preamble.some((item) => item.trim())) {
        const content = preamble.join('\n').trim()
        if (content && sections.length < KNOWLEDGE_MAX_SECTIONS) {
          sections.push({
            id: `s${sections.length + 1}`,
            level: 0,
            heading: '正文',
            content:
              content.length > KNOWLEDGE_MAX_SECTION_CHARS
                ? content.slice(0, KNOWLEDGE_MAX_SECTION_CHARS)
                : content
          })
          if (content.length > KNOWLEDGE_MAX_SECTION_CHARS) contentTruncated = true
        } else if (content) {
          truncated = true
        }
      }
      preamble = []
      flush()
      const level = heading[1].length
      while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop()
      stack.push({ level, text: heading[2].trim() })
      current = {
        heading: stack.map((item) => item.text).join(' / '),
        level,
        lines: []
      }
      continue
    }

    appendLine(line)
  }

  if (!current && preamble.some((item) => item.trim())) {
    const content = preamble.join('\n').trim()
    if (content && sections.length < KNOWLEDGE_MAX_SECTIONS) {
      sections.push({
        id: `s${sections.length + 1}`,
        level: 0,
        heading: '正文',
        content:
          content.length > KNOWLEDGE_MAX_SECTION_CHARS
            ? content.slice(0, KNOWLEDGE_MAX_SECTION_CHARS)
            : content
      })
      if (content.length > KNOWLEDGE_MAX_SECTION_CHARS) contentTruncated = true
    } else if (content) {
      truncated = true
    }
  }
  flush()

  if (truncated) {
    warnings.push(`章节超过 ${KNOWLEDGE_MAX_SECTIONS} 个，超出部分未索引。`)
  }
  if (contentTruncated) {
    warnings.push(`单个章节超过 ${KNOWLEDGE_MAX_SECTION_CHARS} 字符，超出部分已截断。`)
  }
  return { sections, warnings }
}

/**
 * 解析 Markdown 手册。frontmatter 只做键值读取，正文只做标题拆分；
 * 不解析 HTML、链接、图片或代码执行语义。
 */
export function parseMarkdownKnowledge(input: {
  content: string
  fileName: string
  now: number
}): ParsedMarkdownKnowledge {
  const { fields, body, warnings } = parseFrontmatter(input.content)
  const fallbackTitle =
    input.fileName.replace(/\.(md|markdown)$/i, '').trim() || '未命名手册'

  const title = clip(fields.get('title') ?? '', 120) || fallbackTitle
  const version = clip(fields.get('version') ?? '', 40) || '1.0'
  const env = parseEnv(fields.get('env') ?? '', warnings)
  const status = parseStatus(fields.get('status') ?? '', warnings)
  const expiresAt = parseKnowledgeDate(fields.get('expiresAt') ?? '', false)
  if (fields.get('expiresAt') && !expiresAt) {
    warnings.push('有效期无法解析，已忽略。')
  }

  let connectionNames: string[] = []
  try {
    connectionNames = uniqueTexts(splitList(fields.get('connections') ?? ''), KNOWLEDGE_MAX_CONNECTIONS)
  } catch {
    warnings.push(`连接名称过多或过长，最多 ${KNOWLEDGE_MAX_CONNECTIONS} 个。`)
  }

  let applicableConditions: string[] = []
  try {
    applicableConditions = uniqueTexts(
      splitList(fields.get('conditions') ?? ''),
      KNOWLEDGE_MAX_CONDITIONS
    )
  } catch {
    warnings.push(`适用条件过多或过长，最多 ${KNOWLEDGE_MAX_CONDITIONS} 条。`)
  }

  const sections = parseMarkdownSections(body)
  warnings.push(...sections.warnings)
  if (sections.sections.length === 0) {
    throw new Error('Markdown 文档没有可索引的正文')
  }

  return {
    metadata: {
      title,
      version,
      env,
      project: clip(fields.get('project') ?? '', 80),
      connectionNames,
      applicableConditions,
      maintainer: clip(fields.get('maintainer') ?? '', 40) || '未填写',
      status,
      expiresAt: expiresAt ?? null
    },
    sections: sections.sections,
    warnings
  }
}

function projectFromConditions(conditions: readonly string[]): string | null {
  for (const condition of conditions) {
    const match = condition.match(/^\s*项目\s*[=:：]\s*(.+)$/)
    if (match && match[1].trim()) return match[1].trim()
  }
  return null
}

/** 已审核复盘条目映射为只读知识文档；不复制日志正文。 */
export function buildPostmortemKnowledgeDocument(
  entry: PostmortemKnowledgeEntry
): KnowledgeDocument {
  const sections: KnowledgeSection[] = []
  const push = (id: string, heading: string, lines: readonly string[]): void => {
    const content = lines.filter((item) => item.trim()).join('\n').trim()
    if (!content) return
    sections.push({ id, level: 1, heading, content })
  }
  push('facts', '已确认事实', entry.facts)
  push('followups', '后续检查项', entry.followUps)
  push('conditions', '适用条件', entry.applicableConditions)
  push(
    'evidence',
    '证据引用',
    entry.evidenceRefs.map(
      (item) =>
        `${item.label}（${item.type} · ${item.id}${item.at ? ` · ${item.at}` : ''}）`
    )
  )

  return {
    id: `pm:${entry.id}`,
    kind: 'postmortem',
    title: entry.title,
    version: String(entry.version),
    env: entry.env,
    project: projectFromConditions(entry.applicableConditions),
    connectionIds: [entry.connectionId],
    connectionNames: [entry.connectionName],
    applicableConditions: [...entry.applicableConditions],
    maintainer: entry.reviewer,
    status: entry.status === 'superseded' ? 'superseded' : 'active',
    expiresAt: null,
    sourceRef: entry.eventId,
    sourcePath: null,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    sections
  }
}

export function buildMarkdownKnowledgeDocument(input: {
  id: string
  metadata: MarkdownMetadata
  sections: KnowledgeSection[]
  sourcePath: string
  connections: KnowledgeConnectionRef[]
  createdAt: string
  updatedAt: string
}): KnowledgeDocument {
  const bindings = resolveConnectionBindings(input.metadata.connectionNames, input.connections)
  return {
    id: input.id,
    kind: 'markdown',
    title: input.metadata.title,
    version: input.metadata.version,
    env: input.metadata.env,
    project: input.metadata.project || null,
    connectionIds: bindings.connectionIds,
    connectionNames: bindings.connectionNames,
    applicableConditions: [...input.metadata.applicableConditions],
    maintainer: input.metadata.maintainer,
    status: input.metadata.status,
    expiresAt: input.metadata.expiresAt,
    sourceRef: input.sourcePath,
    sourcePath: input.sourcePath,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    sections: input.sections
  }
}

export function resolveConnectionBindings(
  names: readonly string[],
  connections: readonly KnowledgeConnectionRef[]
): ConnectionBindings {
  const byName = new Map(connections.map((item) => [item.name, item.id]))
  const connectionNames = uniqueTexts(names, KNOWLEDGE_MAX_CONNECTIONS)
  const connectionIds: string[] = []
  const unresolved: string[] = []
  for (const name of connectionNames) {
    const id = byName.get(name)
    if (id) {
      if (!connectionIds.includes(id)) connectionIds.push(id)
    } else {
      unresolved.push(name)
    }
  }
  return { connectionIds, connectionNames, unresolved }
}

export function effectiveKnowledgeStatus(
  document: Pick<KnowledgeDocument, 'status' | 'expiresAt'>,
  now: number
): KnowledgeDocumentStatus {
  if (document.status === 'superseded') return 'superseded'
  if (document.status === 'expired') return 'expired'
  const expires = Date.parse(document.expiresAt ?? '')
  if (Number.isFinite(expires) && expires < now) return 'expired'
  return 'active'
}

export function toKnowledgeDocumentSummary(
  document: KnowledgeDocument,
  now: number
): KnowledgeDocumentSummary {
  return {
    id: document.id,
    kind: document.kind,
    title: document.title,
    version: document.version,
    env: document.env,
    project: document.project,
    connectionIds: [...document.connectionIds],
    connectionNames: [...document.connectionNames],
    applicableConditions: [...document.applicableConditions],
    maintainer: document.maintainer,
    status: effectiveKnowledgeStatus(document, now),
    expiresAt: document.expiresAt,
    sourceRef: document.sourceRef,
    sectionCount: document.sections.length,
    updatedAt: document.updatedAt
  }
}

export function normalizeKnowledgeSearchInput(
  input: KnowledgeSearchInput
): NormalizedKnowledgeSearchInput {
  if (!input || typeof input !== 'object') throw new Error('检索参数无效')
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  if (!query) throw new Error('检索关键词不能为空')
  if (query.length > KNOWLEDGE_MAX_QUERY_CHARS) {
    throw new Error(`检索关键词不能超过 ${KNOWLEDGE_MAX_QUERY_CHARS} 个字符`)
  }
  if (input.env !== undefined && !['prod', 'test', 'local'].includes(input.env)) {
    throw new Error('环境筛选无效')
  }
  const text = (value: unknown, label: string, max = 80): string | null => {
    if (value === undefined || value === null) return null
    if (typeof value !== 'string') throw new Error(`${label}必须是文本`)
    const trimmed = value.trim()
    if (trimmed.length > max) throw new Error(`${label}过长`)
    return trimmed || null
  }
  const limit =
    typeof input.limit === 'number' && Number.isFinite(input.limit)
      ? Math.max(1, Math.min(KNOWLEDGE_MAX_RESULTS, Math.trunc(input.limit)))
      : KNOWLEDGE_DEFAULT_RESULTS

  return {
    query,
    env: input.env ?? null,
    connectionId: text(input.connectionId, '连接 ID', 128),
    project: text(input.project, '项目'),
    version: text(input.version, '版本'),
    condition: text(input.condition, '适用条件'),
    includeHistory: input.includeHistory === true,
    limit
  }
}

export function normalizeKnowledgeLibraryQuery(
  input: KnowledgeLibraryQueryInput | undefined
): { includeHistory: boolean } {
  return { includeHistory: input?.includeHistory === true }
}

export function normalizeKnowledgeMetadataInput(input: KnowledgeMetadataInput): KnowledgeMetadataInput {
  if (!input || typeof input !== 'object') throw new Error('文档参数无效')
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (!id) throw new Error('文档 ID 不能为空')

  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title) throw new Error('标题不能为空')
  if (title.length > 120) throw new Error('标题不能超过 120 个字符')

  const version = typeof input.version === 'string' ? input.version.trim() : ''
  if (!version) throw new Error('版本不能为空')
  if (version.length > 40) throw new Error('版本不能超过 40 个字符')

  if (input.env !== null && !['prod', 'test', 'local'].includes(input.env)) {
    throw new Error('环境无效')
  }

  const project = typeof input.project === 'string' ? input.project.trim() : ''
  if (project.length > 80) throw new Error('项目不能超过 80 个字符')

  const maintainer = typeof input.maintainer === 'string' ? input.maintainer.trim() : ''
  if (!maintainer) throw new Error('维护人不能为空')
  if (maintainer.length > 40) throw new Error('维护人不能超过 40 个字符')

  if (input.status !== 'active' && input.status !== 'expired') {
    throw new Error('状态无效')
  }

  const connectionNames = Array.isArray(input.connectionNames)
    ? uniqueTexts(input.connectionNames, KNOWLEDGE_MAX_CONNECTIONS)
    : []
  const applicableConditions = Array.isArray(input.applicableConditions)
    ? uniqueTexts(input.applicableConditions, KNOWLEDGE_MAX_CONDITIONS)
    : []

  return {
    id,
    title,
    version,
    env: input.env,
    project,
    connectionNames,
    applicableConditions,
    maintainer,
    status: input.status,
    expiresAt:
      input.expiresAt === null || input.expiresAt === undefined
        ? null
        : parseKnowledgeDate(input.expiresAt, true)
  }
}

const CJK = /[\u4e00-\u9fff]/

/** 中文按连续片段与二元组切分，拉丁字母/数字按词切分；结果去重并限量。 */
export function tokenizeKnowledgeQuery(query: string): string[] {
  const compact = query.toLowerCase().trim()
  if (!compact) return []
  const terms = new Set<string>()
  const segments = compact.split(/[^\p{L}\p{N}]+/u)
  for (const segment of segments) {
    if (!segment) continue
    const runs = segment.match(/[\u4e00-\u9fff]+|[a-z0-9][a-z0-9._-]*/g) ?? []
    for (const run of runs) {
      if (CJK.test(run)) {
        terms.add(run)
        if (run.length > 2) {
          for (let index = 0; index < run.length - 1; index += 1) {
            terms.add(run.slice(index, index + 2))
          }
        }
      } else if (run.length >= 2) {
        terms.add(run)
      } else if (run.length === 1 && /[0-9]/.test(run)) {
        terms.add(run)
      }
    }
  }
  return [...terms].slice(0, KNOWLEDGE_MAX_TERMS)
}

function compactPhrase(query: string): string {
  return query.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function countOccurrences(content: string, term: string): number {
  if (!term) return 0
  let count = 0
  let index = content.indexOf(term)
  while (index >= 0 && count < 5) {
    count += 1
    index = content.indexOf(term, index + term.length)
  }
  return count
}

function scoreTitle(title: string, terms: readonly string[], phrase: string): number {
  let score = 0
  for (const term of terms) {
    if (title.includes(term)) score += 4
  }
  if (phrase.length >= 2 && title.includes(phrase)) score += 10
  return score
}

function scoreSection(section: KnowledgeSection, terms: readonly string[], phrase: string): number {
  const heading = section.heading.toLowerCase()
  const content = section.content.toLowerCase()
  let score = 0
  for (const term of terms) {
    if (heading.includes(term)) score += 6
    const count = countOccurrences(content, term)
    if (count > 0) score += Math.min(count, 3) * 2
  }
  if (phrase.length >= 2) {
    if (heading.includes(phrase)) score += 10
    if (content.includes(phrase)) score += 8
  }
  return score
}

function buildSnippet(section: KnowledgeSection, terms: readonly string[], phrase: string): string {
  const content = collapse(section.content)
  if (!content) return clip(section.heading, KNOWLEDGE_SNIPPET_CHARS)
  let index = -1
  for (const term of [phrase, ...terms]) {
    if (term.length < 2) continue
    const found = content.toLowerCase().indexOf(term)
    if (found >= 0 && (index < 0 || found < index)) index = found
  }
  if (index < 0) index = 0
  const start = Math.max(0, index - 60)
  const end = Math.min(content.length, index + 150)
  return `${start > 0 ? '…' : ''}${content.slice(start, end)}${
    end < content.length ? '…' : ''
  }`.slice(0, KNOWLEDGE_SNIPPET_CHARS)
}

function documentMatchesApplicability(
  document: KnowledgeDocument,
  input: NormalizedKnowledgeSearchInput
): boolean {
  if (input.env && document.env !== null && document.env !== input.env) return false
  if (
    input.connectionId &&
    document.connectionIds.length > 0 &&
    !document.connectionIds.includes(input.connectionId)
  ) {
    return false
  }
  if (input.project) {
    const project = document.project?.toLowerCase() ?? ''
    if (project !== input.project.toLowerCase()) return false
  }
  if (input.version && !document.version.toLowerCase().includes(input.version.toLowerCase())) {
    return false
  }
  if (input.condition) {
    const needle = input.condition.toLowerCase()
    if (!document.applicableConditions.some((item) => item.toLowerCase().includes(needle))) {
      return false
    }
  }
  return true
}

function evaluateApplicability(
  document: KnowledgeDocument,
  input: NormalizedKnowledgeSearchInput
): KnowledgeApplicability {
  const reasons: string[] = []
  const unknown: string[] = []

  if (document.env === null) {
    reasons.push('环境：不限定')
  } else {
    reasons.push(`环境：${ENV_LABEL[document.env]}`)
    if (input.env) reasons.push('当前环境匹配')
    else unknown.push('未指定当前环境，无法判断是否适用')
  }

  if (document.connectionNames.length === 0) {
    reasons.push('连接：不限定')
  } else {
    reasons.push(`连接：${document.connectionNames.join('、')}`)
    if (input.connectionId) reasons.push('当前连接匹配')
    else unknown.push('未指定当前连接，无法判断是否适用')
  }

  return {
    status: unknown.length > 0 ? 'unknown' : 'match',
    reasons: [...reasons, ...unknown]
  }
}

export function isKnowledgeDocumentInScope(
  document: KnowledgeDocument,
  scope: ReadonlySet<string> | null
): boolean {
  if (scope === null) return true
  if (document.connectionIds.length === 0) return true
  return document.connectionIds.some((id) => scope.has(id))
}

export function conflictKey(
  document: Pick<
    KnowledgeDocument,
    'kind' | 'sourceRef' | 'title' | 'env' | 'project' | 'connectionIds'
  >
): string {
  if (document.kind === 'postmortem') return `postmortem:${document.sourceRef}`
  return [
    'markdown',
    collapse(document.title).toLowerCase(),
    document.env ?? '*',
    (document.project ?? '').toLowerCase(),
    [...document.connectionIds].sort().join(',')
  ].join('|')
}

function detectConflicts(hits: KnowledgeSearchHit[]): KnowledgeConflict[] {
  const groups = new Map<string, KnowledgeSearchHit[]>()
  for (const hit of hits) {
    if (hit.document.status !== 'active') continue
    const key = conflictKey(hit.document)
    const list = groups.get(key) ?? []
    list.push(hit)
    groups.set(key, list)
  }

  const conflicts: KnowledgeConflict[] = []
  for (const [key, group] of groups) {
    if (group.length < 2) continue
    const versions = [...new Set(group.map((item) => item.document.version))]
    const updatedAt = new Set(group.map((item) => item.document.updatedAt))
    if (versions.length < 2 && updatedAt.size < 2) continue
    const first = group[0].document
    conflicts.push({
      key,
      title: first.title,
      documentIds: group.map((item) => item.document.id),
      versions,
      detail: `「${first.title}」在相同范围内存在 ${group.length} 个有效版本（${versions.join(
        '、'
      )}）。请确认哪个版本适用于当前环境，未核对前不要混用。`
    })
  }
  return conflicts
}

export interface KnowledgeSearchContext {
  now: number
  scope: ReadonlySet<string> | null
  sourceStates: KnowledgeSourceState[]
  scopeLimited: boolean
}

/** 纯函数检索：先过滤范围，再评分；不读取任何外部状态。 */
export function searchKnowledgeDocuments(
  documents: readonly KnowledgeDocument[],
  input: NormalizedKnowledgeSearchInput,
  context: KnowledgeSearchContext
): KnowledgeSearchResult {
  const terms = tokenizeKnowledgeQuery(input.query)
  const phrase = compactPhrase(input.query)
  const stats: KnowledgeSearchStats = {
    indexedDocuments: documents.length,
    indexedSections: documents.reduce((total, item) => total + item.sections.length, 0),
    matchedDocuments: 0,
    excludedByScope: 0,
    excludedByApplicability: 0,
    excludedByHistory: 0
  }

  const candidates: {
    document: KnowledgeDocument
    summary: KnowledgeDocumentSummary
    score: number
    sections: { section: KnowledgeSection; score: number }[]
  }[] = []

  for (const document of documents) {
    if (!isKnowledgeDocumentInScope(document, context.scope) ||
      (context.scope && document.connectionIds.some(id => !context.scope!.has(id)))) {
      stats.excludedByScope += 1
      continue
    }
    const summary = toKnowledgeDocumentSummary(document, context.now)
    if (summary.status === 'superseded' && !input.includeHistory) {
      stats.excludedByHistory += 1
      continue
    }
    if (!documentMatchesApplicability(document, input)) {
      stats.excludedByApplicability += 1
      continue
    }

    const titleScore = scoreTitle(document.title.toLowerCase(), terms, phrase)
    const matches = document.sections
      .map((section) => ({ section, score: scoreSection(section, terms, phrase) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, KNOWLEDGE_MAX_CITATIONS)
    const sectionScore = matches.reduce((total, item) => total + item.score, 0)
    const score = (titleScore + sectionScore) * (document.learningConfidence === undefined ? 1 : document.learningConfidence / 100)
    if (score <= 0) continue
    // 仅标题命中时仍需给出来源章节，片段取首段开头，避免只有标题没有上下文。
    const citations =
      matches.length > 0
        ? matches
        : document.sections.slice(0, 1).map((item) => ({ section: item, score: 0 }))
    candidates.push({ document, summary, score, sections: citations })
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const updated = Date.parse(b.document.updatedAt) - Date.parse(a.document.updatedAt)
    if (Number.isFinite(updated) && updated !== 0) return updated
    return a.document.title.localeCompare(b.document.title, 'zh-CN')
  })
  const selected = candidates.slice(0, input.limit)

  const hits: KnowledgeSearchHit[] = selected.map((candidate) => {
    const warnings: string[] = []
    if (candidate.summary.status === 'expired') {
      warnings.push(
        `该文档已过期${
          candidate.summary.expiresAt ? `（有效期至 ${candidate.summary.expiresAt.slice(0, 10)}）` : ''
        }，不能作为当前处理方案。`
      )
    } else if (candidate.summary.status === 'superseded') {
      warnings.push('该文档已被新版本替代，仅用于历史对照。')
    }

    const citations: KnowledgeCitation[] = candidate.sections.map((item) => ({
      documentId: candidate.document.id,
      documentTitle: candidate.document.title,
      kind: candidate.document.kind,
      version: candidate.document.version,
      status: candidate.summary.status,
      sectionId: item.section.id,
      sectionTitle: item.section.heading,
      snippet: buildSnippet(item.section, terms, phrase),
      score: item.score
    }))

    return {
      document: candidate.summary,
      score: candidate.score,
      citations,
      applicability: evaluateApplicability(candidate.document, input),
      warnings
    }
  })

  stats.matchedDocuments = candidates.length
  const conflicts = detectConflicts(hits)
  const warnings: string[] = []
  if (candidates.length > selected.length) {
    warnings.push(
      `共命中 ${candidates.length} 份文档，当前只返回得分最高的 ${selected.length} 份。`
    )
  }
  if (context.scopeLimited && stats.excludedByScope > 0) {
    warnings.push(`有 ${stats.excludedByScope} 份文档不在当前任务作用域内，未参与检索。`)
  }
  if (stats.excludedByHistory > 0) {
    warnings.push(
      `有 ${stats.excludedByHistory} 份历史版本默认未检索；需要对照时开启「包含历史版本」。`
    )
  }
  if (stats.excludedByApplicability > 0) {
    warnings.push(
      `有 ${stats.excludedByApplicability} 份文档不符合当前环境/连接/项目/版本/条件筛选，未参与排序。`
    )
  }
  for (const source of context.sourceStates) {
    if (source.status === 'failed') {
      warnings.push(`${source.detail}，结果可能不完整。`)
    }
  }
  const expiredCount = hits.filter((item) => item.document.status === 'expired').length
  if (expiredCount > 0 && hits.length > expiredCount) {
    warnings.push(`命中包含 ${expiredCount} 份已过期资料，请核对有效期后再使用。`)
  }
  if (conflicts.length > 0) {
    warnings.push(`检测到 ${conflicts.length} 组资料冲突，请确认版本后再采用。`)
  }

  let status: KnowledgeSearchResult['status'] = 'ok'
  if (hits.length === 0) {
    status = 'no-match'
    warnings.push(
      '未在已索引资料中找到匹配内容。可以更换关键词、检查筛选条件，或在「知识库」导入 Markdown 手册；不要用推测代替资料。'
    )
  } else if (hits.every((item) => item.document.status !== 'active')) {
    status = 'stale-only'
    warnings.push(
      '命中的资料均为历史版本或已过期，不能作为当前环境的执行方案；请核对最新版本或补充验证。'
    )
  }

  return {
    query: input.query,
    status,
    hits,
    conflicts,
    warnings,
    sourceStates: context.sourceStates,
    stats,
    scopeLimited: context.scopeLimited,
    generatedAt: new Date(context.now).toISOString()
  }
}

export function buildKnowledgeLibrary(input: {
  documents: readonly KnowledgeDocument[]
  includeHistory: boolean
  scope: ReadonlySet<string> | null
  now: number
  sourceStates: KnowledgeSourceState[]
}): KnowledgeLibrary {
  const visible = input.documents
    .filter((document) => isKnowledgeDocumentInScope(document, input.scope))
    .map((document) => toKnowledgeDocumentSummary(document, input.now))
    .filter((document) => input.includeHistory || document.status !== 'superseded')
    .sort((a, b) => {
      const updated = Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      if (Number.isFinite(updated) && updated !== 0) return updated
      return a.title.localeCompare(b.title, 'zh-CN')
    })

  return {
    documents: visible,
    totals: {
      documents: visible.length,
      active: visible.filter((item) => item.status === 'active').length,
      expired: visible.filter((item) => item.status === 'expired').length,
      superseded: visible.filter((item) => item.status === 'superseded').length,
      sections: visible.reduce((total, item) => total + item.sectionCount, 0)
    },
    sourceStates: input.sourceStates,
    generatedAt: new Date(input.now).toISOString(),
    scopeLimited: input.scope !== null
  }
}

export function knowledgeSourceState(
  id: KnowledgeSourceState['id'],
  label: string,
  count: number,
  error: string | undefined
): KnowledgeSourceState {
  if (error) {
    return {
      id,
      status: 'failed',
      count: 0,
      detail: `${label}读取失败`,
      error: messageOf(error)
    }
  }
  return {
    id,
    status: count > 0 ? 'ok' : 'empty',
    count,
    detail: count > 0 ? `${label} ${count} 份` : `尚未收录${label}`
  }
}
