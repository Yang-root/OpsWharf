/**
 * MongoDB 只读守卫：在服务层对 IPC 与 AI 两条入口统一生效。
 * 结构上只暴露读方法，这里额外拒绝服务端 JS 与写入型聚合。
 */

const FORBIDDEN_OPERATORS = new Set(['$where', '$function', '$accumulator'])
const WRITE_STAGES = new Set(['$out', '$merge'])
const MAX_TEXT_BYTES = 256 * 1024
const MAX_DEPTH = 20
const MAX_PIPELINE_STAGES = 30
export const MONGO_DEFAULT_LIMIT = 200
export const MONGO_MAX_LIMIT = 2000

function textBytes(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

/** IPC 与 AI 传入的是已解析对象，按紧凑 JSON 计算体积上限。 */
function assertSerializedSize(value: unknown, label: string): void {
  let bytes = 0
  try {
    bytes = textBytes(JSON.stringify(value) ?? '')
  } catch {
    return
  }
  if (bytes > MAX_TEXT_BYTES) {
    throw new Error(`${label}超过 ${MAX_TEXT_BYTES / 1024} KB`)
  }
}

function assertDepth(value: unknown, label: string, depth = 0): void {
  if (depth > MAX_DEPTH) throw new Error(`${label}嵌套层级过深（上限 ${MAX_DEPTH}）`)
  if (Array.isArray(value)) {
    for (const item of value) assertDepth(item, label, depth + 1)
    return
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    for (const item of Object.values(value as Record<string, unknown>)) {
      assertDepth(item, label, depth + 1)
    }
  }
}

/** 校验递归内容：拒绝服务端 JS 操作符、写入阶段与不可序列化类型。 */
function assertReadOnlyValue(value: unknown, label: string, depth = 0): void {
  if (depth > MAX_DEPTH) throw new Error(`${label}嵌套层级过深（上限 ${MAX_DEPTH}）`)
  if (value === null || typeof value === 'string' || typeof value === 'number') return
  if (typeof value === 'boolean') return
  if (value instanceof Date) return
  if (Array.isArray(value)) {
    for (const item of value) assertReadOnlyValue(item, label, depth + 1)
    return
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_OPERATORS.has(key)) {
        throw new Error(`${label}包含不允许的操作符 ${key}（禁止服务端 JavaScript）`)
      }
      if (WRITE_STAGES.has(key)) {
        throw new Error(`${label}包含写入型聚合阶段 ${key}`)
      }
      assertReadOnlyValue(item, label, depth + 1)
    }
    return
  }
  throw new Error(`${label}包含不支持的值类型`)
}

/** 解析编辑器里的 JSON 文本；空文本按空对象处理。 */
export function parseMongoJsonText(text: string, label: string): unknown {
  const raw = text.trim()
  if (!raw) return {}
  if (textBytes(raw) > MAX_TEXT_BYTES) {
    throw new Error(`${label}超过 ${MAX_TEXT_BYTES / 1024} KB`)
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (error) {
    const message = error instanceof Error ? error.message : '格式错误'
    throw new Error(`${label}不是合法 JSON：${message}`)
  }
  assertDepth(value, label)
  return value
}

export function asMongoObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Date) {
    throw new Error(`${label}必须是 JSON 对象`)
  }
  assertReadOnlyValue(value, label)
  assertSerializedSize(value, label)
  return value as Record<string, unknown>
}

export function asMongoPipeline(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error('pipeline 必须是 JSON 数组')
  if (value.length > MAX_PIPELINE_STAGES) {
    throw new Error(`pipeline 阶段过多（上限 ${MAX_PIPELINE_STAGES}）`)
  }
  const stages = value.map((stage, index) => {
    const label = `pipeline 第 ${index + 1} 阶段`
    if (!stage || typeof stage !== 'object' || Array.isArray(stage)) {
      throw new Error(`${label}必须是 JSON 对象`)
    }
    const keys = Object.keys(stage as Record<string, unknown>)
    if (keys.length !== 1) throw new Error(`${label}只能包含一个阶段操作符`)
    assertReadOnlyValue(stage, label)
    return stage as Record<string, unknown>
  })
  assertSerializedSize(stages, 'pipeline')
  return stages
}

/** 数据库 / 集合名基础校验；权限与存在性由服务端判断。 */
export function assertMongoName(value: unknown, label: string): string {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name) throw new Error(`请填写${label}`)
  if (name.length > 120) throw new Error(`${label}过长`)
  if (/[\0/\\]/.test(name)) throw new Error(`${label}包含非法字符`)
  return name
}

/** distinct 字段：允许点号路径，禁止以 $ 开头。 */
export function assertMongoField(value: unknown): string {
  const field = typeof value === 'string' ? value.trim() : ''
  if (!field) throw new Error('请填写去重字段')
  if (field.length > 200) throw new Error('去重字段过长')
  if (field.startsWith('$') || field.includes('\0')) throw new Error('去重字段格式不正确')
  return field
}

export function assertMongoLimit(value: unknown, fallback = MONGO_DEFAULT_LIMIT): number {
  if (value === undefined || value === null) return fallback
  const limit = Number(value)
  if (!Number.isInteger(limit) || limit < 1) throw new Error('limit 需为正整数')
  return Math.min(limit, MONGO_MAX_LIMIT)
}
