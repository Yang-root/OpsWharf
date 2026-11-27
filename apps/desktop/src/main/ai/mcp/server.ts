import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** 单个工具返回给模型的文本上限，超出截断。 */
const MAX_RESULT_BYTES = 64 * 1024
const MAX_BODY_BYTES = 1024 * 1024
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']

export interface McpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** 写工具标记：tools/list 输出 readOnlyHint=false */
  write?: boolean
  handler: (input: Record<string, unknown>) => Promise<unknown>
}

export interface McpServerHandle {
  url: string
  token: string
  close: () => Promise<void>
}

interface RpcRequest {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: unknown
}

interface RpcError {
  code: number
  message: string
}

/** 截断超大结果，避免一次性把数据库内容灌进模型上下文。 */
function toText(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (Buffer.byteLength(text, 'utf8') <= MAX_RESULT_BYTES) return text
  return `${text.slice(0, MAX_RESULT_BYTES)}\n…（结果已截断，请缩小查询范围）`
}

function error(id: number | string, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } as RpcError }
}

/** 处理单条 JSON-RPC 消息；通知返回 null。 */
export async function handleRpcMessage(
  message: RpcRequest,
  tools: readonly McpToolDefinition[]
): Promise<Record<string, unknown> | null> {
  const { id, method, params } = message

  // MCP 通知（notifications/initialized 等）不需要响应
  if (id === undefined) return null
  if (method === undefined) return error(id, -32600, 'Invalid Request')

  if (method === 'initialize') {
    const requested = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion
    const protocolVersion =
      typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : SUPPORTED_PROTOCOL_VERSIONS[0]

    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'ops-mcp', version: '0.1.0' }
      }
    }
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} }
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: { readOnlyHint: tool.write !== true }
        }))
      }
    }
  }

  if (method === 'tools/call') {
    const call = params as { name?: unknown; arguments?: unknown } | undefined
    const name = typeof call?.name === 'string' ? call.name : ''
    const tool = tools.find((item) => item.name === name)
    if (!tool) return error(id, -32602, `Unknown tool: ${name || '(missing)'}`)

    const input =
      call?.arguments && typeof call.arguments === 'object' && !Array.isArray(call.arguments)
        ? (call.arguments as Record<string, unknown>)
        : {}

    try {
      const result = await tool.handler(input)
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: toText(result) }], isError: false }
      }
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: detail }], isError: true }
      }
    }
  }

  return error(id, -32601, `Method not found: ${method}`)
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store'
  })
  response.end(text)
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buffer = chunk as Buffer
    total += buffer.length
    if (total > MAX_BODY_BYTES) throw new Error('请求体过大')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function authorized(request: IncomingMessage, token: string): boolean {
  return request.headers.authorization === `Bearer ${token}`
}

/**
 * 启动只读运维 MCP server。
 * 仅监听 127.0.0.1，使用每次启动生成的随机 Bearer Token。
 */
export async function startMcpServer(tools: readonly McpToolDefinition[]): Promise<McpServerHandle> {
  const token = randomBytes(32).toString('hex')
  const server: Server = createServer((request, response) => {
    void handleHttp(request, response, tools, token)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const address = server.address() as AddressInfo
  const close = async (): Promise<void> => {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    token,
    close
  }
}

async function handleHttp(
  request: IncomingMessage,
  response: ServerResponse,
  tools: readonly McpToolDefinition[],
  token: string
): Promise<void> {
  if (new URL(request.url ?? '/', 'http://localhost').pathname !== '/mcp') {
    writeJson(response, 404, { error: 'not found' })
    return
  }

  if (!authorized(request, token)) {
    writeJson(response, 401, { error: 'unauthorized' })
    return
  }

  if (request.method !== 'POST') {
    // Streamable HTTP 客户端只在需要服务端推送时才使用 GET，本 server 不提供
    writeJson(response, 405, { error: 'method not allowed' })
    return
  }

  let payload: unknown
  try {
    payload = JSON.parse(await readBody(request))
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    writeJson(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: detail } })
    return
  }

  if (Array.isArray(payload)) {
    const responses = await Promise.all(
      payload.map((item) => handleRpcMessage(item as RpcRequest, tools))
    )
    const present = responses.filter((item): item is Record<string, unknown> => item !== null)
    if (present.length === 0) {
      response.writeHead(202)
      response.end()
      return
    }
    writeJson(response, 200, present)
    return
  }

  const result = await handleRpcMessage(payload as RpcRequest, tools)
  if (result === null) {
    response.writeHead(202)
    response.end()
    return
  }
  writeJson(response, 200, result)
}
