import { describe, expect, it } from 'vitest'
import { maskSensitive } from './mask'

describe('maskSensitive', () => {
  it('完整遮盖带空格的凭据与环境变量', () => {
    expect(maskSensitive('DB_PASSWORD="two words"')).toBe('DB_PASSWORD="***"')
    expect(maskSensitive('{"access_token":"sensitive value"}')).toBe('{"access_token":"***"}')
  })
  it('脱敏密码字段', () => {
    expect(maskSensitive('password=abc123, host=db')).toBe('password=***, host=db')
    expect(maskSensitive('api_key: "sk-123456"')).toBe('api_key: "***"')
  })

  it('脱敏带凭据的 URL', () => {
    expect(maskSensitive('mysql://root:secret@127.0.0.1:3306/shop')).toBe(
      'mysql://root:***@127.0.0.1:3306/shop'
    )
  })

  it('脱敏手机号', () => {
    expect(maskSensitive("SELECT * FROM users WHERE phone = '13812345678'")).toContain(
      '138****5678'
    )
  })

  it('脱敏身份证号', () => {
    expect(maskSensitive('身份证 110105199001011234')).toContain('110105********1234')
  })

  it('脱敏私钥块', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----'
    expect(maskSensitive(`key:\n${pem}`)).toBe('key:\n[已脱敏私钥]')
  })

  it('脱敏 Bearer Token', () => {
    expect(maskSensitive('Authorization: Bearer abcdefghijklmnop')).toBe(
      'Authorization: Bearer ***'
    )
  })

  it('不误伤普通 SQL', () => {
    const sql = 'SELECT token, secret FROM users WHERE id = 1'
    expect(maskSensitive(sql)).toBe(sql)
  })

  it('脱敏 JSON 敏感字段与 Redis AUTH 参数', () => {
    const filter = '{"password": "secret", "status": "ok"}'
    expect(maskSensitive(filter)).toBe('{"password": "***", "status": "ok"}')
    expect(maskSensitive('AUTH my-token')).toBe('AUTH ***')
    expect(maskSensitive('AUTH default my-token')).toBe('AUTH ***')
  })

  it('脱敏 HuggingFace、ModelScope 与 OpsWharf 随机部署令牌', () => {
    const hf = 'hf_AbCdEfGhIjKlMnOpQrStUvWxYz1234'
    const ms = 'ms-12345678-abcd-efgh-ijkl-9876543210'
    const ow = 'sk-ow-AbCdEfGhIjKlMnOpQrStUvWxYz12'
    const text = `pull ${hf} and ${ms} with ${ow}`
    const masked = maskSensitive(text)
    expect(masked).not.toContain(hf)
    expect(masked).not.toContain(ms)
    expect(masked).not.toContain(ow)
    expect(masked).toContain('[已脱敏令牌]')
  })
})
