import { describe, expect, it } from 'vitest'
import { AcpClient, splitLines } from './acp-client'

describe('splitLines', () => {
  it('保留不完整行并在下一块补全', () => {
    const first = splitLines('', '{"a":1}\n{"b"')
    expect(first.lines).toEqual(['{"a":1}'])
    expect(first.rest).toBe('{"b"')

    const second = splitLines(first.rest, ':2}\n')
    expect(second.lines).toEqual(['{"b":2}'])
    expect(second.rest).toBe('')
  })

  it('忽略空行', () => {
    expect(splitLines('', '\n\n{"a":1}\r\n\n').lines).toEqual(['{"a":1}'])
  })
})

describe('AcpClient', () => {
  it('关联请求/响应，并应答服务端请求', async () => {
    const script = [
      "const readline = require('node:readline')",
      "const rl = readline.createInterface({ input: process.stdin })",
      "rl.on('line', (line) => {",
      '  const msg = JSON.parse(line)',
      "  if (msg.method === 'initialize') {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { server: 'fake' } }) + '\\n')",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 'srv-1', method: 'session/request_permission', params: {} }) + '\\n')",
      "  } else if (msg.method === 'session/new') {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1' } }) + '\\n')",
      "  } else if (msg.id === 'srv-1') {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1' } }) + '\\n')",
      '  }',
      '})'
    ].join('\n')

    let notified: ((params: unknown) => void) | null = null
    const received = new Promise<unknown>((resolve) => {
      notified = resolve
    })
    const requests: string[] = []

    const client = new AcpClient({
      binPath: process.execPath,
      args: ['-e', script],
      cwd: process.cwd(),
      env: process.env,
      onNotification: (method, params) => {
        if (method === 'session/update') notified?.(params)
      },
      onRequest: (method) => {
        requests.push(method)
        return { outcome: { outcome: 'selected', optionId: 'reject-once' } }
      },
      onExit: () => {}
    })

    await expect(client.request('initialize', {}, 5000)).resolves.toEqual({ server: 'fake' })
    await expect(client.request('session/new', {}, 5000)).resolves.toEqual({ sessionId: 's1' })
    await expect(received).resolves.toEqual({ sessionId: 's1' })
    expect(requests).toEqual(['session/request_permission'])

    await client.dispose()
  })
})
