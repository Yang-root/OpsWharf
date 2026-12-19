import { createServer, type RequestListener } from 'node:http'
import { expect, it } from 'vitest'
import { fetchAlerts, validateAddress } from './alertmanager'

const sample = {
  fingerprint: 'abc01234', startsAt: '2026-12-16T00:00:00.333Z',
  labels: { alertname: 'DiskHigh', instance: 'node-1:9100', env: 'prod', severity: 'critical' },
  annotations: { summary: 'private' }, status: { state: 'active' }
}

async function loopback(handler: RequestListener, run: (address: string) => Promise<void>) {
  const server = createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const bound = server.address()
    if (!bound || typeof bound === 'string') throw new Error('回环服务未启动')
    await run('http://127.0.0.1:' + bound.port)
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

it('仅接受服务基址及字面回环明文地址', () => {
  expect(validateAddress('https://EXAMPLE.invalid:9093/')).toBe('https://example.invalid:9093')
  expect(validateAddress('http://[::1]:9093')).toBe('http://[::1]:9093')
  for (const value of ['http://127.1', 'http://localhost', 'http://2130706433', 'http://127.0.0.1.invalid',
    'http://192.0.2.1', 'https://a:b@example.invalid', 'ftp://127.0.0.1', 'https://a?', 'https://a#',
    'https://a/..', 'https://a/api', 'https://a:65536', 'https://a\\b']) {
    expect(() => validateAddress(value)).toThrow()
  }
})

it('固定路径只读获取快照，只返回允许字段', async () => {
  const requests: unknown[] = []
  await loopback((req, res) => {
    requests.push([req.method, req.url, req.headers.authorization])
    res.end(JSON.stringify([sample, { ...sample, fingerprint: 'other', labels: {
      alertname: '<img src=x>', environment: 'local', instance: '[::1]:9093'
    }, status: { state: 'suppressed' } }]))
  }, async base => {
    const alerts = await fetchAlerts(base, 'test-credential', new AbortController().signal)
    expect(requests).toEqual([['GET', '/api/v2/alerts', 'Bearer test-credential']])
    expect(alerts[0]).toEqual({
      title: 'DiskHigh', fingerprint: sample.fingerprint, startsAt: Date.parse(sample.startsAt),
      instance: 'node-1:9100', env: 'prod', observation: 'active', severity: 'critical'
    })
    expect(alerts[1]).toMatchObject({ title: '外部监控告警', observation: 'suppressed', env: 'local' })
  })
})

it('任一异常项、反射凭据或超限即拒绝整个快照', async () => {
  const responses = ['{}', '[', JSON.stringify([sample, {}]), JSON.stringify(Array(1001).fill(sample)),
    JSON.stringify([{ ...sample, fingerprint: 'token-fixture' }]),
    JSON.stringify([{ ...sample, startsAt: '2026-02-30T00:00:00Z' }]),
    JSON.stringify([{ ...sample, status: { state: 'unknown' } }]),
    JSON.stringify([{ ...sample, labels: { ...sample.labels, environment: 'test' } }]),
    ' '.repeat(2 * 1024 * 1024) + '[]']
  let body = ''
  await loopback((_, res) => { res.write(body); res.end() }, async base => {
    for (body of responses) {
      await expect(fetchAlerts(base, 'token-fixture', new AbortController().signal)).rejects.toThrow('监控同步失败')
    }
  })
})

it('拒绝重定向、授权错误和超时，错误不回显服务端内容', async () => {
  const paths: unknown[] = []
  let code = 302
  await loopback((req, res) => {
    paths.push(req.url)
    if (code) res.writeHead(code, { location: '/other' }).end('token-fixture')
  }, async base => {
    for (code of [302, 401, 0]) {
      await expect(fetchAlerts(base, 'token-fixture', AbortSignal.timeout(code ? 2000 : 100)))
        .rejects.toThrow(/^监控同步失败，请检查地址、授权和响应格式$/)
    }
    expect(paths.length).toBeGreaterThanOrEqual(2)
    expect(paths.every(path => path === '/api/v2/alerts')).toBe(true)
  })
})
