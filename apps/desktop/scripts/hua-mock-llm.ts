/** Scriptable local Anthropic Messages SSE server for Hua development mock mode. */

import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIP, type AddressInfo } from 'node:net'

/** Configuration for the Hua development mock LLM server. */
export interface HuaMockLlmServerOptions {
  /** Loopback host to bind; defaults to `127.0.0.1`. */
  readonly host?: string
  /** TCP port to bind; `0` requests an OS-assigned port. */
  readonly port?: number
  /** Expected `x-api-key` header value; omitted to accept any request. */
  readonly apiKey?: string
  /** Fallback text reply for ordinary prompts that do not trigger a scripted tool call. */
  readonly defaultReply: string
}

/** Running Hua development mock LLM server handle. */
export interface HuaMockLlmServer {
  /** Base URL without `/v1`; the Messages endpoint is `/v1/messages`. */
  readonly baseURL: string
  /** Bound TCP port. */
  readonly port: number
  /** Stop accepting requests and close open connections. */
  close(): Promise<void>
}

interface MessageSseEvent {
  readonly type: string
  readonly [field: string]: unknown
}

type ScriptedResponse =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'tool_use'; readonly name: string; readonly input: Record<string, unknown> }

const CANVAS_ADD_TOOL = 'canvas_add_nodes'
const DEFAULT_CANVAS_NODE_TEXT = '你好 Hua'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasTool(body: Record<string, unknown>, toolName: string): boolean {
  if (!Array.isArray(body.tools)) return false
  return body.tools.some(entry => isRecord(entry) && entry.name === toolName)
}

function messageBlocks(message: Record<string, unknown>): readonly Record<string, unknown>[] {
  if (!Array.isArray(message.content)) return []
  return message.content.filter(isRecord)
}

function messageText(message: Record<string, unknown>): string {
  if (typeof message.content === 'string') return message.content
  return messageBlocks(message)
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string)
    .join('\n')
}

function hasToolResult(message: Record<string, unknown>): boolean {
  return messageBlocks(message).some(block => block.type === 'tool_result')
}

function hasToolError(message: Record<string, unknown>): boolean {
  return messageBlocks(message).some(block => block.type === 'tool_result' && block.is_error === true)
}

function extractNodeText(prompt: string): string {
  const patterns = [
    /『([^』]+)』/u,
    /「([^」]+)」/u,
    /“([^”]+)”/u,
    /"([^"]+)"/u,
    /'([^']+)'/u,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(prompt)?.[1]?.trim()
    if (match) return match
  }
  return DEFAULT_CANVAS_NODE_TEXT
}

function requestsCanvasAddNode(prompt: string): boolean {
  const normalized = prompt.trim()
  if (normalized === '') return false
  if (normalized.includes(CANVAS_ADD_TOOL)) return true
  const mentionsCanvas = /画布|canvas/iu.test(normalized)
  const mentionsNode = /节点|node/iu.test(normalized)
  return mentionsCanvas && mentionsNode
}

function lastAddedNodeTitle(messages: readonly Record<string, unknown>[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.role !== 'assistant') continue
    for (const block of messageBlocks(message)) {
      if (block.type !== 'tool_use' || block.name !== CANVAS_ADD_TOOL || !isRecord(block.input)) continue
      const nodes = block.input.nodes
      if (!Array.isArray(nodes) || nodes.length === 0) continue
      const first = nodes[0]
      if (isRecord(first) && typeof first.title === 'string' && first.title.trim() !== '') {
        return first.title.trim()
      }
    }
  }
  return null
}

function stripSystemReminders(text: string): string {
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, '').trim()
}

function trailingUserMessages(messages: readonly Record<string, unknown>[]): readonly Record<string, unknown>[] {
  const trailing: Record<string, unknown>[] = []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.role !== 'user') break
    trailing.push(message)
  }
  return trailing.reverse()
}

/**
 * Resolve one scripted mock response from an Anthropic Messages request body.
 *
 * @param body - Parsed JSON request body.
 * @param defaultReply - Fallback reply when no scripted rule matches.
 * @returns The scripted text or tool_use response to emit.
 */
export function resolveHuaMockResponse(body: unknown, defaultReply: string): ScriptedResponse {
  if (!isRecord(body) || !Array.isArray(body.messages)) {
    return { kind: 'text', text: defaultReply }
  }
  const messages = body.messages.filter(isRecord)
  const trailingUsers = trailingUserMessages(messages)
  if (trailingUsers.length === 0) {
    return { kind: 'text', text: defaultReply }
  }
  if (trailingUsers.some(hasToolResult)) {
    if (trailingUsers.some(hasToolError)) {
      return { kind: 'text', text: '调用画布工具失败，请检查画布状态后重试。' }
    }
    const title = lastAddedNodeTitle(messages.slice(0, messages.length - trailingUsers.length))
    return {
      kind: 'text',
      text: title ? `已在画布上添加文本节点「${title}」。` : '已在画布上添加文本节点。',
    }
  }
  const prompt = trailingUsers
    .map(message => stripSystemReminders(messageText(message)))
    .filter(text => text !== '')
    .join('\n')
  if (hasTool(body, CANVAS_ADD_TOOL) && requestsCanvasAddNode(prompt)) {
    const text = extractNodeText(prompt)
    return {
      kind: 'tool_use',
      name: CANVAS_ADD_TOOL,
      input: { nodes: [{ title: text, text }] },
    }
  }
  return { kind: 'text', text: defaultReply }
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

function writeSse(response: ServerResponse, payload: MessageSseEvent): void {
  response.write(`event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`)
}

function sendScriptedResponse(
  response: ServerResponse,
  scripted: ScriptedResponse,
  sequenceNumber: number,
  model: string,
): void {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    'connection': 'keep-alive',
  })
  response.flushHeaders()
  writeSse(response, {
    type: 'message_start',
    message: {
      id: `msg_hua_mock_${String(sequenceNumber)}`,
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 3, output_tokens: 0 },
    },
  })
  if (scripted.kind === 'tool_use') {
    const encoded = JSON.stringify(scripted.input)
    const midpoint = Math.max(1, Math.floor(encoded.length / 2))
    writeSse(response, {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_use',
        id: `toolu_hua_mock_${String(sequenceNumber)}`,
        name: scripted.name,
        input: {},
      },
    })
    writeSse(response, {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: encoded.slice(0, midpoint) },
    })
    if (midpoint < encoded.length) {
      writeSse(response, {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: encoded.slice(midpoint) },
      })
    }
    writeSse(response, { type: 'content_block_stop', index: 0 })
    writeSse(response, {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 16 },
    })
  } else {
    writeSse(response, {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    })
    writeSse(response, {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: scripted.text },
    })
    writeSse(response, { type: 'content_block_stop', index: 0 })
    writeSse(response, {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: Array.from(scripted.text).length },
    })
  }
  writeSse(response, { type: 'message_stop' })
  response.end()
}

/**
 * Start a local Anthropic Messages SSE server for Hua development mock mode.
 *
 * @param options - Listener, authentication, and default reply options.
 * @returns The bound server handle and close disposer.
 */
export async function startHuaMockLlmServer(options: HuaMockLlmServerOptions): Promise<HuaMockLlmServer> {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 0
  let sequenceNumber = 0

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = new URL(request.url ?? '/', 'http://mock.invalid').pathname
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'POST' }).end()
      return
    }
    if (!path.endsWith('/v1/messages')) {
      response.writeHead(404).end()
      return
    }
    if (options.apiKey !== undefined && request.headers['x-api-key'] !== options.apiKey) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'invalid mock API key', code: 'invalid_api_key' } }))
      return
    }
    let body: unknown
    try {
      body = await readJsonBody(request)
    } catch (_invalidJson: unknown) {
      // Invalid request JSON fails immediately with a standard 400 response.
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'request body must be valid JSON', code: 'invalid_json' } }))
      return
    }
    sequenceNumber += 1
    const model = isRecord(body) && typeof body.model === 'string' && body.model !== '' ? body.model : 'mock-model'
    const scripted = resolveHuaMockResponse(body, options.defaultReply)
    sendScriptedResponse(response, scripted, sequenceNumber, model)
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy(error instanceof Error ? error : new Error(String(error)))
        return
      }
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'mock server handler failed', code: 'MOCK_HANDLER_FAILED' } }))
    })
  })

  let closing: Promise<void> | undefined
  const close = (): Promise<void> => (closing ??= new Promise((resolveClose) => {
    server.close(() => { resolveClose() })
    server.closeAllConnections()
  }))

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, host, () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })

  const address = server.address() as AddressInfo
  const advertisedHost = isIP(host) === 6 ? `[${host}]` : host
  return {
    baseURL: `http://${advertisedHost}:${String(address.port)}`,
    port: address.port,
    close,
  }
}
