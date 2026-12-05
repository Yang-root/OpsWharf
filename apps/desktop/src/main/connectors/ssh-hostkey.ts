import { createHash } from 'node:crypto'

/**
 * SSH 主机公钥指纹：`SHA256:<base64>`，与 `ssh-keygen -lf` 的 SHA256 列一致，
 * 便于用户人工核对。
 */
export function fingerprintHostKey(key: Buffer): string {
  const digest = createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
  return `SHA256:${digest}`
}

/** 主机公钥算法名，用于展示与审计。 */
export function hostKeyAlgorithm(key: Buffer, fallback = 'unknown'): string {
  // ssh2 不直接给出算法名，但公钥 blob 前 4 字节是算法名的长度，随后是算法名
  if (key.length < 4) return fallback
  const length = key.readUInt32BE(0)
  if (length <= 0 || length > 64 || 4 + length > key.length) return fallback
  const name = key.subarray(4, 4 + length).toString('ascii')
  return /^[a-z0-9@.-]+$/i.test(name) ? name : fallback
}

/** 指纹比较：忽略大小写与空白，其余必须一致。 */
export function sameFingerprint(expected: string, actual: string): boolean {
  const normalize = (value: string): string => value.replace(/\s+/g, '').toLowerCase()
  if (!expected || !actual) return false
  return normalize(expected) === normalize(actual)
}

/** 保存前的格式校验：`SHA256:` + base64（43/44 字符，允许结尾 =）。 */
export function isValidFingerprint(value: string): boolean {
  return /^SHA256:[A-Za-z0-9+/]{43}=?$/.test(value.trim())
}
