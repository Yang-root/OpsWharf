/** 发送给模型前的脱敏规则；宁可多脱敏，也不把凭据带出本机。 */

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi
const CREDENTIAL_URL = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^@\s/]+)@/gi
const SECRET_LITERAL = /(["']?\b(?:(?:[a-z0-9]+[_-]){0,5}(?:password|passwd|pwd|secret|token|api[_-]?key))["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s",';}]+)/gi
const SECRET_FIELD =
  /\b(password|passwd|pwd|secret|token|api[_-]?key)\b(\s*[:=]\s*)(["']?)([^\s"',;]+)/gi
/** JSON/Mongo filter 中的带引号敏感字段，如 `"password": "xxx"`。 */
const QUOTED_SECRET_FIELD =
  /(["'])(password|passwd|pwd|secret|token|api[_-]?key)\1(\s*:\s*)(["']?)([^\s"',;}]+)/gi
/** Redis AUTH 等命令参数脱敏。 */
const AUTH_COMMAND = /\b(AUTH)\s+\S+(?:\s+\S+)?/gi
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi
const LLM_TOKEN = /\b(?:hf_[A-Za-z0-9]{16,}|ms-[A-Za-z0-9_-]{16,}|sk-ow-[A-Za-z0-9_-]{16,})\b/g
const PHONE = /(?<!\d)(1[3-9]\d{9})(?!\d)/g
const ID_CARD = /(?<![\dXx])(\d{17}[\dXx])(?![\dXx])/g

function maskPhone(value: string): string {
  return `${value.slice(0, 3)}****${value.slice(7)}`
}

function maskIdCard(value: string): string {
  return `${value.slice(0, 6)}********${value.slice(-4)}`
}

/**
 * 替换文本中的凭据与个人敏感信息。
 * 纯函数，供 Prompt 组装与单测复用。
 */
export function maskSensitive(text: string): string {
  if (!text) return text

  return text
    .replace(PRIVATE_KEY, '[已脱敏私钥]')
    .replace(SECRET_LITERAL, (match, prefix: string) => {
      const quote = match[prefix.length]
      return prefix + (quote === '"' || quote === "'" ? quote + '***' + quote : '***')
    })
    .replace(CREDENTIAL_URL, '$1$2:***@')
    .replace(
      QUOTED_SECRET_FIELD,
      (_match, quote: string, key: string, separator: string, valueQuote: string) =>
        `${quote}${key}${quote}${separator}${valueQuote}***`
    )
    .replace(SECRET_FIELD, (_match, key: string, separator: string, quote: string) =>
      `${key}${separator}${quote}***`
    )
    .replace(AUTH_COMMAND, '$1 ***')
    .replace(BEARER, 'Bearer ***')
    .replace(LLM_TOKEN, '[已脱敏令牌]')
    .replace(PHONE, (value) => maskPhone(value))
    .replace(ID_CARD, (value) => maskIdCard(value))
}
