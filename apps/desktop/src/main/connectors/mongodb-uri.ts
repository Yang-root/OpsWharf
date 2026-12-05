/** MongoDB 连接串解析与密码注入：保持密码永不进入 connections.json 或导出文件。 */

export interface ParsedMongoUri {
  uri: string
  scheme: 'mongodb' | 'mongodb+srv'
  /** 展示用主机：多节点时取第一个 seed */
  host: string
  port: number
  username: string
  database: string
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** 解析并校验连接串；密码必须走独立密码框。 */
export function parseMongoUri(raw: string | undefined): ParsedMongoUri {
  const uri = (raw ?? '').trim()
  if (!uri) throw new Error('请填写 MongoDB 连接串')
  if (uri.length > 2048) throw new Error('MongoDB 连接串过长')

  const match = /^(mongodb(?:\+srv)?):\/\/([^/?#]*)(?:\/([^?#]*))?/i.exec(uri)
  if (!match) throw new Error('连接串需以 mongodb:// 或 mongodb+srv:// 开头')

  const scheme = match[1].toLowerCase() as ParsedMongoUri['scheme']
  const authority = match[2] ?? ''
  if (!authority) throw new Error('连接串缺少主机地址')

  const at = authority.lastIndexOf('@')
  const userinfo = at >= 0 ? authority.slice(0, at) : ''
  const hosts = at >= 0 ? authority.slice(at + 1) : authority
  if (!hosts) throw new Error('连接串缺少主机地址')
  if (userinfo.includes(':')) {
    throw new Error('连接串中不要包含密码，请把密码填写在密码框')
  }

  const firstHost = hosts.split(',')[0] ?? ''
  const portMatch = /:(\d+)$/.exec(firstHost)
  const port = portMatch ? Number(portMatch[1]) : 27017
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('连接串端口需在 1-65535 之间')
  }
  if (scheme === 'mongodb+srv' && portMatch) {
    throw new Error('mongodb+srv 连接串不能指定端口')
  }

  const host = firstHost.replace(/:\d+$/, '')
  if (!host) throw new Error('连接串缺少主机地址')

  return {
    uri,
    scheme,
    host,
    port,
    username: safeDecode(userinfo),
    database: safeDecode(match[3] ?? '')
  }
}

/** 把密码注入连接串；多节点连接串不走 URL，直接替换 userinfo。 */
export function buildMongoUri(uri: string, password: string | null): string {
  if (!password) return uri

  const match = /^(mongodb(?:\+srv)?):\/\/([^/?#]*)([\s\S]*)$/i.exec(uri)
  if (!match) throw new Error('连接串格式不正确')
  const authority = match[2] ?? ''
  const at = authority.lastIndexOf('@')
  if (at < 0) throw new Error('连接串需包含用户名才能使用密码')
  const userinfo = authority.slice(0, at)
  if (!userinfo) throw new Error('连接串需包含用户名才能使用密码')

  const encoded = encodeURIComponent(password)
  return `${match[1]}://${userinfo}:${encoded}@${authority.slice(at + 1)}${match[3] ?? ''}`
}
