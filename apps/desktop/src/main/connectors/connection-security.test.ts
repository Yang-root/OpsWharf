import { describe, expect, it } from 'vitest'
import { buildSslOptions } from './tls-options'
import { fingerprintHostKey, hostKeyAlgorithm, isValidFingerprint, sameFingerprint } from './ssh-hostkey'

/** 构造一段合法的 SSH 公钥 blob：4 字节长度 + 算法名 + 随机内容。 */
function hostKeyBlob(algorithm = 'ssh-ed25519'): Buffer {
  const name = Buffer.from(algorithm, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(name.length, 0)
  const payload = Buffer.alloc(32, 7)
  return Buffer.concat([length, name, payload])
}

describe('fingerprintHostKey', () => {
  it('输出 SHA256: 前缀的 base64（无填充）', () => {
    const fingerprint = fingerprintHostKey(Buffer.from('abc'))
    expect(fingerprint.startsWith('SHA256:')).toBe(true)
    expect(fingerprint).toHaveLength('SHA256:'.length + 43)
  })

  it('相同字节得到相同指纹，不同字节不同', () => {
    const a = hostKeyBlob()
    const b = hostKeyBlob()
    expect(fingerprintHostKey(a)).toBe(fingerprintHostKey(b))
    expect(fingerprintHostKey(a)).not.toBe(fingerprintHostKey(Buffer.from('other')))
  })

  it('格式校验接受自身输出，拒绝明显错误', () => {
    expect(isValidFingerprint(fingerprintHostKey(hostKeyBlob()))).toBe(true)
    expect(isValidFingerprint('SHA256:short')).toBe(false)
    expect(isValidFingerprint('md5:aa:bb')).toBe(false)
    expect(isValidFingerprint('')).toBe(false)
  })
})

describe('sameFingerprint', () => {
  it('忽略大小写与空白', () => {
    const value = fingerprintHostKey(hostKeyBlob())
    expect(sameFingerprint(value, value.toUpperCase())).toBe(true)
    expect(sameFingerprint(` ${value} `, value)).toBe(true)
  })

  it('不同指纹或空值不匹配', () => {
    expect(sameFingerprint(fingerprintHostKey(Buffer.from('a')), fingerprintHostKey(Buffer.from('b')))).toBe(
      false
    )
    expect(sameFingerprint('', fingerprintHostKey(Buffer.from('a')))).toBe(false)
  })
})

describe('hostKeyAlgorithm', () => {
  it('解析公钥 blob 中的算法名', () => {
    expect(hostKeyAlgorithm(hostKeyBlob('ssh-ed25519'))).toBe('ssh-ed25519')
    expect(hostKeyAlgorithm(hostKeyBlob('ssh-rsa'))).toBe('ssh-rsa')
  })

  it('非法 blob 回退', () => {
    expect(hostKeyAlgorithm(Buffer.alloc(2), 'unknown')).toBe('unknown')
    expect(hostKeyAlgorithm(Buffer.from('nonsense-blob'), 'unknown')).toBe('unknown')
  })
})

describe('buildSslOptions', () => {
  it('disable 返回 undefined', () => {
    expect(buildSslOptions('disable', '')).toBeUndefined()
  })

  it('require 只加密，不校验证书', () => {
    expect(buildSslOptions('require', '')).toEqual({ rejectUnauthorized: false })
  })

  it('verify-ca 校链并跳过主机名', () => {
    const options = buildSslOptions('verify-ca', 'PEM')
    expect(options?.rejectUnauthorized).toBe(true)
    expect(options?.ca).toBe('PEM')
    expect(options?.checkServerIdentity?.()).toBeUndefined()
  })

  it('verify-full 校链且保留主机名校验', () => {
    const options = buildSslOptions('verify-full', 'PEM')
    expect(options?.rejectUnauthorized).toBe(true)
    expect(options?.ca).toBe('PEM')
    expect(options?.checkServerIdentity).toBeUndefined()
    // mysql2 只有 verifyIdentity=true 才会启用主机名校验
    expect(options?.verifyIdentity).toBe(true)
  })
})
