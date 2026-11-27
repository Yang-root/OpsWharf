import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { describe, expect, it } from 'vitest'
import { handleRpcMessage, startMcpServer, type McpToolDefinition } from './server'

const tools: McpToolDefinition[] = [
  {
    name: 'echo',
    description: '回显参数',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    handler: async (input) => ({ echo: input.value })
  },
  {
    name: 'fail',
    description: '总是失败',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      throw new Error('boom')
    }
  }
]

describe('handleRpcMessage', () => {
  it('初始化时协商协议版本并提供只读工具注解', async () => {
    const init = await handleRpcMessage(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      tools
    )
    expect(init?.result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: false } }
    })

    const list = await handleRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, tools)
    const listed = (list?.result as { tools: { name: string; annotations: unknown }[] }).tools
    expect(listed.map((tool) => tool.name)).toEqual(['echo', 'fail'])
    expect(listed[0].annotations).toEqual({ readOnlyHint: true })
  })

  it('调用工具并包装成功、失败与未知工具', async () => {
    const ok = await handleRpcMessage(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { value: 'x' } } },
      tools
    )
    expect(ok?.result).toMatchObject({
      isError: false,
      content: [{ type: 'text', text: '{"echo":"x"}' }]
    })

    const failed = await handleRpcMessage(
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'fail' } },
      tools
    )
    expect(failed?.result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'boom' }]
    })

    const unknown = await handleRpcMessage(
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope' } },
      tools
    )
    expect(unknown).toMatchObject({ error: { code: -32602 } })
  })

  it('通知不返回响应', async () => {
    await expect(
      handleRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, tools)
    ).resolves.toBeNull()
  })
})

describe('startMcpServer', () => {
  it('只接受携带 Bearer Token 的请求', async () => {
    const handle = await startMcpServer(tools)
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const headers = { 'Content-Type': 'application/json' }

    try {
      const denied = await fetch(handle.url, { method: 'POST', headers, body })
      expect(denied.status).toBe(401)

      const allowed = await fetch(handle.url, {
        method: 'POST',
        headers: { ...headers, Authorization: `Bearer ${handle.token}` },
        body
      })
      expect(allowed.status).toBe(200)
      const payload = (await allowed.json()) as { result?: { tools?: unknown[] } }
      expect(payload.result?.tools).toHaveLength(2)
    } finally {
      await handle.close()
    }
  })

  it('与 DSH 使用的 MCP 客户端完成握手、列工具与调用', async () => {
    const handle = await startMcpServer(tools)
    const transport = new StreamableHTTPClientTransport(new URL(handle.url), {
      requestInit: { headers: { Authorization: `Bearer ${handle.token}` } }
    })
    const client = new Client({ name: 'ops-test', version: '1.0.0' })

    try {
      await client.connect(transport)
      const listed = await client.listTools()
      expect(listed.tools.map((tool) => tool.name)).toEqual(['echo', 'fail'])

      const result = await client.callTool({ name: 'echo', arguments: { value: 'x' } })
      expect(result.isError).toBe(false)
      expect(result.content).toEqual([{ type: 'text', text: '{"echo":"x"}' }])
    } finally {
      await client.close()
      await handle.close()
    }
  })
})
