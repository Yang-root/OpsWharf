import type { TlsMode } from '../../shared/api'

/** 传给 mysql2 / pg 的 ssl 选项；两者底层都是 tls.connect，字段同构。 */
export interface SslOptions {
  ca?: string
  rejectUnauthorized: boolean
  /** 返回 undefined 表示跳过主机名校验（仅 verify-ca 使用） */
  checkServerIdentity?: () => undefined
}

/**
 * TLS 模式到驱动选项的映射。
 * require 只加密不校验，防不了中间人；verify-ca 校链不校主机名；verify-full 两者都校。
 */
export function buildSslOptions(mode: TlsMode, ca: string): SslOptions | undefined {
  if (mode === 'disable') return undefined
  if (mode === 'require') return { rejectUnauthorized: false }
  if (mode === 'verify-ca') {
    return { ca, rejectUnauthorized: true, checkServerIdentity: () => undefined }
  }
  return { ca, rejectUnauthorized: true }
}

/** 直接从连接记录取 TLS 选项，避免每个调用点重复拼 mode/ca。 */
export function sslOptionsFor(connection: { tlsMode?: TlsMode; tlsCa?: string }): SslOptions | undefined {
  return buildSslOptions(connection.tlsMode ?? 'disable', connection.tlsCa ?? '')
}
